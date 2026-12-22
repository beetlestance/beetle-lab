import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import type { Readable, Writable } from 'node:stream';
import {
  ENGINE_LINK_LAUNCH_ENV,
  ENGINE_LINK_LOST_EXIT,
  ENGINE_LINK_RENEW_MS,
  ENGINE_LINK_REPORT_URL_ENV,
  ENGINE_LINK_UPLOAD_EXIT,
} from '@beetle/contracts/engine-link';
import type { EngineLinkUpload } from '@beetle/contracts/engine-link';
import { AgentLink } from './client.js';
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
/** Awaits a write on a pipe; the pipe's own back-pressure paces a download. */
async function write(stream: Writable, frame: Buffer): Promise<void> {
  if (!stream.write(frame)) await once(stream, 'drain');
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
    if (size !== file.size || hash.digest('hex') !== file.sha256) throw new Error('download');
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
    } else if (type === 'X' && uploads.idle) {
      return { exitCode: (JSON.parse(payload.toString('utf8')) as { exitCode: number }).exitCode, files: uploads.done };
    } else if (!(await uploads.accept(type, payload))) throw new Error('upload');
  }
  return undefined;
}
interface Control {
  stop(): void;
  lost(): boolean;
}
function supervise(link: AgentLink, core: ChildProcess, settings: Settings): Control {
  let lastGood = Date.now();
  let lostFlag = false;
  let stops = 0;
  const timer = setInterval(() => {
    void link
      .renew()
      .then(() => {
        lastGood = Date.now();
      })
      .catch(() => {
        // A refusal can never recover, and silence past the token's life means the agent cannot hear this engine.
        if (Date.now() - lastGood > settings.ttlMs - 2 * ENGINE_LINK_RENEW_MS) {
          lostFlag = true;
          core.stdin?.write(encodeFrame('K'));
        }
      });
  }, ENGINE_LINK_RENEW_MS);
  timer.unref();
  core.once('exit', () => clearInterval(timer));
  return {
    stop() {
      stops++;
      core.stdin?.write(encodeFrame(stops === 1 ? 'T' : 'K'));
      if (stops === 1) setTimeout(() => core.stdin?.write(encodeFrame('K')), GRACE_MS - 1000).unref();
    },
    lost: () => lostFlag,
  };
}
/** The reporting entrypoint: register, run the core, relay, upload and report the wrapper's exit. */
export async function reportRun(settings: Settings): Promise<number> {
  const link = new AgentLink(settings.url, settings.launch);
  const registration = await link.register();
  const core = launchCore(settings);
  const control = supervise(link, core, settings);
  process.on('SIGTERM', () => control.stop());
  process.on('SIGINT', () => control.stop());
  const exited = new Promise<number | null>((resolve) =>
    core.once('exit', (code, signal) => resolve(signal ? null : code)),
  );
  core.stdin?.on('error', () => undefined);
  try {
    await pushInputs(link, registration.files, core.stdin!);
    const outcome = await relay(link, core.stdio[3] as Readable);
    if (!outcome) throw new Error('upload');
    await link.complete({ exitCode: outcome.exitCode, files: outcome.files });
    core.stdin?.end();
    await exited;
    return control.lost() ? ENGINE_LINK_LOST_EXIT : outcome.exitCode;
  } catch {
    core.stdin?.write(encodeFrame('K'));
    const code = await Promise.race([
      exited,
      new Promise<number | null>((resolve) => setTimeout(() => resolve(null), GRACE_MS)),
    ]);
    core.kill('SIGKILL');
    return control.lost() ? ENGINE_LINK_LOST_EXIT : code === null ? ENGINE_LINK_UPLOAD_EXIT : ENGINE_LINK_UPLOAD_EXIT;
  }
}
