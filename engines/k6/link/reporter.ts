import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { Readable, Writable } from 'node:stream';
import {
  ENGINE_LINK_INPUT_EXIT,
  ENGINE_LINK_LAUNCH_ENV,
  ENGINE_LINK_LOST_EXIT,
  ENGINE_LINK_RENEW_MS,
  ENGINE_LINK_REPORT_URL_ENV,
  ENGINE_LINK_UPLOAD_EXIT,
} from '@beetle/contracts/engine-link';
import type { EngineLinkUpload } from '@beetle/contracts/engine-link';
import { AgentLink, InputRefused, unreachable } from './client.js';
import { encodeFrame, readFrames } from './frames.js';

const ENGINE_USER = 1000;
const GRACE_MS = 8000;
const LIVE_BACKLOG = 1;
interface Settings {
  readonly url: string;
  readonly launch: string;
  readonly coreScript: string;
  readonly ttlMs: number;
}
/**
 * Awaits a write on a pipe or a request; its own back-pressure paces a transfer. A stream that is gone, or
 * goes while waiting, fails the write: a destroyed request never drains, and nothing else would wake this.
 */
function write(stream: Writable, frame: Buffer): Promise<void> {
  if (stream.destroyed) return Promise.reject(new Error('closed'));
  if (stream.write(frame)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const settle = (error?: Error) => {
      stream.off('drain', drained);
      stream.off('error', settle);
      stream.off('close', closed);
      if (error) reject(error);
      else resolve();
    };
    const drained = () => settle();
    const closed = () => settle(new Error('closed'));
    stream.on('drain', drained);
    stream.on('error', settle);
    stream.on('close', closed);
  });
}
async function pushInputs(link: AgentLink, files: readonly Parameters<AgentLink['download']>[0][], core: Writable) {
  for (const file of files) {
    const body = await link.download(file);
    await write(core, encodeFrame('H', JSON.stringify({ kind: file.kind, name: file.name, size: file.size })));
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of body as AsyncIterable<Buffer>) {
      hash.update(chunk);
      size += chunk.length;
      for (let at = 0; at < chunk.length; at += 262_144)
        await write(core, encodeFrame('D', chunk.subarray(at, at + 262_144)));
    }
    // The object may have changed under its recorded size and metadata; only its bytes say so.
    if (size !== file.size || hash.digest('hex') !== file.sha256) throw new InputRefused('integrity');
    await write(core, encodeFrame('Z'));
  }
  await write(core, encodeFrame('S'));
}
function launchCore(settings: Settings): ChildProcess {
  const env = { ...process.env };
  delete env[ENGINE_LINK_LAUNCH_ENV];
  delete env[ENGINE_LINK_REPORT_URL_ENV];
  // k6 and the wrapper run as another user, so neither can read this process's memory or environment.
  return spawn(process.execPath, [settings.coreScript], {
    uid: ENGINE_USER,
    gid: ENGINE_USER,
    env,
    // Root holds no DAC override, so it cannot enter the 0700 input folder; the core moves there itself.
    cwd: '/',
    stdio: ['pipe', 'ignore', 'ignore', 'pipe'],
  });
}
interface Outcome {
  readonly exitCode: number;
  readonly files: readonly EngineLinkUpload[];
}
/** One output file in flight to the agent: hashed as it goes, and only counted when its size and hash match. */
class Sending {
  private readonly hash = createHash('sha256');
  private sent = 0;
  constructor(
    private readonly header: EngineLinkUpload,
    private readonly request: ReturnType<AgentLink['upload']>,
  ) {}
  async data(payload: Buffer): Promise<void> {
    this.hash.update(payload);
    this.sent += payload.length;
    await write(this.request.req, payload);
  }
  async finish(): Promise<EngineLinkUpload> {
    if (this.sent !== this.header.size || this.hash.digest('hex') !== this.header.sha256) throw new Error('upload');
    this.request.req.end();
    await this.request.done;
    return this.header;
  }
}
/** The files the core sends, one at a time and in order. */
class Uploads {
  readonly done: EngineLinkUpload[] = [];
  private current: Sending | undefined;
  constructor(private readonly link: AgentLink) {}
  get idle(): boolean {
    return !this.current;
  }
  /** False when the frame is not one an upload may take at this point. */
  async accept(type: string, payload: Buffer): Promise<boolean> {
    if (type === 'H' && !this.current) {
      const header = JSON.parse(payload.toString('utf8')) as EngineLinkUpload;
      this.current = new Sending(header, this.link.upload(this.done.length, header));
    } else if (type === 'D' && this.current) await this.current.data(payload);
    else if (type === 'Z' && this.current) {
      this.done.push(await this.current.finish());
      this.current = undefined;
    } else return false;
    return true;
  }
}
/** Reads the core's pipe: live frames go up as they arrive, output files go up in the order sent. */
async function relay(link: AgentLink, pipe: Readable): Promise<Outcome | undefined> {
  const uploads = new Uploads(link);
  let liveInFlight = 0;
  for await (const { type, payload } of readFrames(pipe)) {
    if (type === 'L') {
      if (liveInFlight >= LIVE_BACKLOG) continue;
      liveInFlight++;
      void link
        .live(payload)
        .catch(() => undefined)
        .finally(() => liveInFlight--);
    } else if (type === 'E') {
      // Advisory: an agent that does not take it goes on as before.
      void link.loadEnded().catch(() => undefined);
    } else if (type === 'X' && uploads.idle) {
      return { exitCode: (JSON.parse(payload.toString('utf8')) as { exitCode: number }).exitCode, files: uploads.done };
    } else if (!(await uploads.accept(type, payload))) throw new Error('upload');
  }
  return undefined;
}
interface Control {
  stop(): void;
  lost(): boolean;
  /** Settles when the agent has not heard from this engine for most of its token's life. */
  readonly whenLost: Promise<'lost'>;
}
/** How often silence is checked, so a hung renewal cannot hide it. */
const WATCH_MS = 1000;
/**
 * Renews the token every 15 s (two tries, 12 s at most, so renewals never pile up) and declares the engine lost once
 * a renewal has not worked for the token's life less two renewal periods: k6 is then hard-stopped, and the agent
 * closes the run as `runtime_lost` before the token would have expired.
 */
function supervise(link: AgentLink, core: ChildProcess, settings: Settings): Control {
  let lastGood = Date.now();
  let lostFlag = false;
  let renewing = false;
  let stops = 0;
  let markLost: (value: 'lost') => void = () => undefined;
  const whenLost = new Promise<'lost'>((resolve) => (markLost = resolve));
  const declareLost = () => {
    if (lostFlag) return;
    lostFlag = true;
    core.stdin?.write(encodeFrame('K'));
    markLost('lost');
  };
  const silent = () => Date.now() - lastGood > settings.ttlMs - 2 * ENGINE_LINK_RENEW_MS;
  const renewal = setInterval(() => {
    if (renewing) return;
    renewing = true;
    void link
      .renew()
      .then(() => {
        lastGood = Date.now();
      })
      .catch(() => undefined)
      .finally(() => {
        renewing = false;
      });
  }, ENGINE_LINK_RENEW_MS);
  const watchdog = setInterval(() => silent() && declareLost(), WATCH_MS);
  renewal.unref();
  watchdog.unref();
  core.once('exit', () => {
    clearInterval(renewal);
    clearInterval(watchdog);
  });
  return {
    stop() {
      stops++;
      core.stdin?.write(encodeFrame(stops === 1 ? 'T' : 'K'));
      if (stops === 1) setTimeout(() => core.stdin?.write(encodeFrame('K')), GRACE_MS - 1000).unref();
    },
    lost: () => lostFlag,
    whenLost,
  };
}
const delay = (ms: number): Promise<null> => new Promise((resolve) => setTimeout(() => resolve(null), ms).unref());
/** What the reporter exits with when its work failed: the agent unreachable, an input untrusted, or an upload refused. */
function failureExit(error: unknown): number {
  if (error instanceof InputRefused) return ENGINE_LINK_INPUT_EXIT;
  return unreachable(error) ? ENGINE_LINK_LOST_EXIT : ENGINE_LINK_UPLOAD_EXIT;
}
/** Inputs down, k6 run, outputs up, completion sent; resolves with the wrapper's exit once the core has gone quiet. */
async function transfer(
  link: AgentLink,
  registration: Awaited<ReturnType<AgentLink['register']>>,
  core: ChildProcess,
  exited: Promise<number | null>,
): Promise<number> {
  await pushInputs(link, registration.files, core.stdin!);
  const outcome = await relay(link, core.stdio[3] as Readable);
  if (!outcome) throw new Error('upload');
  await link.complete({ exitCode: outcome.exitCode, files: outcome.files });
  core.stdin?.end();
  await Promise.race([exited, delay(GRACE_MS)]);
  return outcome.exitCode;
}
/**
 * The reporting entrypoint: register, run the core, relay, upload and report the wrapper's exit. Every call to the
 * agent is bounded (client.ts), so this settles: with the wrapper's exit, or with 75 (lost), 76 (upload refused)
 * or 77 (an input could not be trusted). The caller then ends the process, which ends the core with it.
 */
export async function reportRun(settings: Settings): Promise<number> {
  const link = new AgentLink(settings.url, settings.launch);
  const registration = await link.register();
  const core = launchCore(settings);
  core.stdin?.on('error', () => undefined);
  const control = supervise(link, core, settings);
  process.on('SIGTERM', () => control.stop());
  process.on('SIGINT', () => control.stop());
  const exited = new Promise<number | null>((resolve) =>
    core.once('exit', (code, signal) => resolve(signal ? null : code)),
  );
  try {
    const result = await Promise.race([transfer(link, registration, core, exited), control.whenLost]);
    return result === 'lost' ? ENGINE_LINK_LOST_EXIT : control.lost() ? ENGINE_LINK_LOST_EXIT : result;
  } catch (error) {
    core.stdin?.write(encodeFrame('K'));
    await Promise.race([exited, delay(GRACE_MS)]);
    try {
      core.kill('SIGKILL');
    } catch {
      /* The reporter has no right to signal another user's process; ending this one ends the container. */
    }
    return control.lost() ? ENGINE_LINK_LOST_EXIT : failureExit(error);
  }
}
