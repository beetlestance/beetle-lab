import { constants } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RESULT_FILE } from './protocol.js';
import type { WorkerResult } from './protocol.js';
import { heartbeatFresh } from './heartbeat.js';

const WAIT_MS = 20_000;
/** Jobs of one sort waiting for the worker at once; more are asked to come back. */
const PENDING = 4;
/** A job nobody asked for again is removed, so the spool does not keep its file. */
const STALE_MS = 600_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export type SpoolRead<T> =
  | { readonly state: 'ready'; readonly value: T }
  | { readonly state: 'pending' | 'limit' | 'malformed' | 'unavailable' };

export interface SpoolJobOptions {
  readonly spool: string;
  /** Directory prefix: `<prefix>-<key>`. */
  readonly prefix: string;
  readonly jobFile: string;
  readonly dataFile: string;
  /** Answers kept in memory, by content. */
  readonly kept: number;
}
export interface SpoolInput {
  readonly key: string;
  readonly job: unknown;
  readonly load: () => Promise<Uint8Array>;
}

async function sweep({ spool, prefix }: SpoolJobOptions): Promise<void> {
  for (const name of await readdir(spool)) {
    if (!name.startsWith(`${prefix}-`)) continue;
    const found = await stat(join(spool, name)).catch(() => undefined);
    if (found && Date.now() - found.mtimeMs > STALE_MS) await rm(join(spool, name), { recursive: true, force: true });
  }
}

async function result(directory: string): Promise<WorkerResult | undefined> {
  const until = Date.now() + WAIT_MS;
  while (Date.now() < until) {
    const text = await readFile(join(directory, RESULT_FILE), 'utf8').catch(() => undefined);
    if (text !== undefined) return JSON.parse(text) as WorkerResult;
    await sleep(200);
  }
  return undefined;
}

async function submit(options: SpoolJobOptions, directory: string, input: SpoolInput): Promise<void> {
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    // Already submitted: the same content is waiting or done.
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
    throw error;
  }
  try {
    const handle = await open(join(directory, options.dataFile), constants.O_WRONLY | constants.O_CREAT, 0o600);
    try {
      await handle.writeFile(await input.load());
    } finally {
      await handle.close();
    }
    // The job file lands last and whole: the worker starts only on a complete spool.
    const temporary = join(directory, `${options.jobFile}.tmp`);
    await writeFile(temporary, JSON.stringify(input.job), { mode: 0o600 });
    await rename(temporary, join(directory, options.jobFile));
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

function read<T>(outcome: WorkerResult): SpoolRead<T> {
  if (outcome.ok) return { state: 'ready', value: JSON.parse(outcome.json) as T };
  return { state: outcome.reason === 'limit' ? 'limit' : outcome.reason === 'malformed' ? 'malformed' : 'unavailable' };
}

/** Hands stored files to the chart worker through its spool; answers are kept by content. */
export function createSpoolJobs<T>(options: SpoolJobOptions): (input: SpoolInput) => Promise<SpoolRead<T>> {
  const kept = new Map<string, SpoolRead<T>>();
  const active = new Map<string, Promise<SpoolRead<T>>>();
  /** One file is in memory at a time: an archive can take an eighth of the backend's memory. */
  let loading: Promise<unknown> = Promise.resolve();
  const submitInTurn = (directory: string, input: SpoolInput): Promise<void> => {
    const submitted = loading.then(() => submit(options, directory, input));
    loading = submitted.catch(() => undefined);
    return submitted;
  };
  const run = async (input: SpoolInput): Promise<SpoolRead<T>> => {
    const directory = join(options.spool, `${options.prefix}-${input.key}`);
    if (!heartbeatFresh(options.spool)) return { state: 'unavailable' };
    await sweep(options);
    await submitInTurn(directory, input);
    const outcome = await result(directory);
    if (!outcome) return { state: 'pending' };
    await rm(directory, { recursive: true, force: true });
    const value = read<T>(outcome);
    if (value.state !== 'unavailable') {
      kept.set(input.key, value);
      if (kept.size > options.kept) kept.delete(kept.keys().next().value!);
    }
    return value;
  };
  return (input) => {
    const known = kept.get(input.key) ?? active.get(input.key);
    if (known) return Promise.resolve(known);
    if (active.size >= PENDING) return Promise.resolve({ state: 'pending' });
    const job = run(input)
      .catch((): SpoolRead<T> => ({ state: 'unavailable' }))
      .finally(() => active.delete(input.key));
    active.set(input.key, job);
    return job;
  };
}
