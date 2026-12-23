/**
 * Run inputs a remote agent was sent by its backend (decision 078). They lie in the provider's input root, in the
 * layout of the backend's own published inputs, so staging reads them exactly as the bundled agent does. A pin per
 * run names the files it needs; a file goes once no pin has named it and a day has passed since it came.
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, rename, rm, rmdir, statfs, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { transferList } from '@beetle/contracts/agent-link';
import type { TransferInput } from '@beetle/contracts/agent-link';

export interface InputRun {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly attemptId: string;
  readonly generation: number;
}
export type ReceiveFailure = 'space' | 'unlisted' | 'torn' | 'busy' | 'closed';
export class ReceiveError extends Error {
  constructor(readonly reason: ReceiveFailure) {
    super(`Input transfer ${reason}`);
  }
}
export interface ReceivedInputsOptions {
  readonly root: string;
  /** Free space transfers must leave; the engine output guard acts below it. */
  readonly minimumFreeBytes: number;
  /** Whether the run still has to copy its inputs; `unknown` is a run the journal does not have. */
  readonly stage: (run: InputRun) => Promise<'before' | 'past' | 'unknown'>;
  readonly now?: () => number;
}
interface Pin extends InputRun {
  readonly inputs: readonly TransferInput[];
}
const SWEEP_MS = 600_000;
const UNUSED_MS = 86_400_000;
/** A run listed but never offered; the backend lists it again whenever it retries. */
const UNOFFERED_MS = 3_600_000;
const PINS = '.runs';
const PARTS = '.parts';
const names = (path: string): Promise<string[]> => readdir(path).catch(() => []);
const pathOf = (run: Pick<InputRun, 'organizationId' | 'workspaceId'>, input: TransferInput): string =>
  join(run.organizationId, run.workspaceId, input.id, input.sha256);

export class ReceivedInputs {
  private work: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private body: Readable | undefined;
  private closed = false;
  private readonly now: () => number;
  constructor(private readonly options: ReceivedInputsOptions) {
    this.now = options.now ?? Date.now;
  }
  /** Drops torn transfers of an earlier process, then sweeps now and every ten minutes. */
  async start(): Promise<void> {
    await rm(this.path(PARTS), { recursive: true, force: true });
    for (const name of [PARTS, PINS]) await mkdir(this.path(name), { mode: 0o700, recursive: true });
    const sweep = () => void this.serial(() => this.sweep(UNUSED_MS)).catch(() => undefined);
    sweep();
    this.timer = setInterval(sweep, SWEEP_MS);
    this.timer.unref();
  }
  /** Keeps the run's files from now on, and says which are not here. */
  list(run: InputRun, inputs: readonly TransferInput[]): Promise<number[]> {
    return this.serial(async () => {
      await this.pin({ ...run, inputs });
      const seen = new Set<string>();
      const missing: number[] = [];
      for (const [at, input] of inputs.entries()) {
        const path = pathOf(run, input);
        if (seen.has(path)) continue;
        seen.add(path);
        if (!(await this.holds(path, input.bytes))) missing.push(at);
      }
      const bytes = missing.reduce((sum, at) => sum + inputs[at]!.bytes, 0);
      if (bytes > 0 && !(await this.fits(bytes))) {
        await this.sweep(0);
        if (!(await this.fits(bytes))) throw new ReceiveError('space');
      }
      return missing;
    });
  }
  /** Takes one listed file; it appears under its name only when its size and SHA-256 are the listed ones. */
  async receive(run: InputRun, at: number, body: Readable): Promise<void> {
    if (this.closed) throw new ReceiveError('closed');
    if (this.body) throw new ReceiveError('busy');
    this.body = body;
    const part = this.path(PARTS, randomUUID());
    try {
      const pin = await this.readPin(run.attemptId);
      const input = pin?.inputs[at];
      if (!pin || !input || pin.organizationId !== run.organizationId || pin.workspaceId !== run.workspaceId)
        throw new ReceiveError('unlisted');
      await store(part, input, body);
      const final = this.path(pathOf(run, input));
      await this.serial(async () => {
        await mkdir(dirname(final), { mode: 0o700, recursive: true });
        // Never replaces a file: a run may be reading it.
        if (!(await this.holds(pathOf(run, input), input.bytes))) await rename(part, final);
      });
    } finally {
      this.body = undefined;
      await rm(part, { force: true });
    }
  }
  /** Ends a transfer under way; the backend sends that file again. */
  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    this.body?.destroy(new ReceiveError('closed'));
    await this.work;
  }
  private path(...parts: string[]): string {
    return join(this.options.root, ...parts);
  }
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.work.then(() => {
      if (this.closed) throw new ReceiveError('closed');
      return task();
    });
    this.work = next.catch(() => undefined);
    return next;
  }
  private async holds(path: string, bytes: number): Promise<boolean> {
    const found = await lstat(this.path(path)).catch(() => undefined);
    return found?.isFile() === true && found.size === bytes;
  }
  private async fits(bytes: number): Promise<boolean> {
    const disk = await statfs(this.options.root);
    return disk.bavail * disk.bsize - bytes >= this.options.minimumFreeBytes;
  }
  private async pin(pin: Pin): Promise<void> {
    const part = this.path(PARTS, randomUUID());
    await writeFile(part, JSON.stringify(pin), { mode: 0o600 });
    await rename(part, this.path(PINS, pin.attemptId));
  }
  private async readPin(attemptId: string): Promise<Pin | undefined> {
    try {
      const value = JSON.parse(await readFile(this.path(PINS, attemptId), 'utf8')) as Pin;
      return { ...value, inputs: transferList(value) };
    } catch {
      return undefined;
    }
  }
  /** Files that runs which have not copied their inputs yet still need; other pins go. */
  private async needed(): Promise<Set<string>> {
    const needed = new Set<string>();
    for (const name of await names(this.path(PINS))) {
      const pin = await this.readPin(name);
      if (pin && !(await this.finished(pin, name))) for (const input of pin.inputs) needed.add(pathOf(pin, input));
      else await rm(this.path(PINS, name), { force: true });
    }
    return needed;
  }
  private async finished(pin: Pin, name: string): Promise<boolean> {
    const stage = await this.options.stage(pin);
    if (stage !== 'unknown') return stage === 'past';
    return this.now() - (await lstat(this.path(PINS, name))).mtimeMs > UNOFFERED_MS;
  }
  private async sweep(unusedMs: number): Promise<void> {
    const needed = await this.needed();
    for (const organization of await names(this.options.root)) {
      if (organization.startsWith('.')) continue;
      for (const workspace of await names(this.path(organization)))
        for (const input of await names(this.path(organization, workspace)))
          await this.sweepInput(join(organization, workspace, input), needed, unusedMs);
    }
  }
  private async sweepInput(folder: string, needed: ReadonlySet<string>, unusedMs: number): Promise<void> {
    for (const name of await names(this.path(folder))) {
      const path = join(folder, name);
      if (needed.has(path)) continue;
      const found = await lstat(this.path(path)).catch(() => undefined);
      if (found && this.now() - found.mtimeMs >= unusedMs) await rm(this.path(path), { force: true });
    }
    // Only an empty folder goes; the next transfer makes it again.
    for (let at = folder; at !== '.'; at = dirname(at))
      if (
        !(await rmdir(this.path(at)).then(
          () => true,
          () => false,
        ))
      )
        return;
  }
}
async function store(part: string, input: TransferInput, body: Readable): Promise<void> {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
  const handle = await open(part, flags, 0o600);
  try {
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of body as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > input.bytes) throw new ReceiveError('torn');
      hash.update(chunk);
      await handle.writeFile(chunk);
    }
    if (size !== input.bytes || hash.digest('hex') !== input.sha256) throw new ReceiveError('torn');
    await handle.sync();
  } catch (error) {
    if (error instanceof ReceiveError || (error as NodeJS.ErrnoException).code === 'ENOSPC') throw error;
    throw new ReceiveError('torn');
  } finally {
    await handle.close();
  }
}
