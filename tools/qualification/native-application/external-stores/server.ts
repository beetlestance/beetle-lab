/**
 * The one real S3 server the external-s3 profile qualifies against: versitygw v1.12.0 (posix
 * backend), the binary `.github/workflows/qualify-external-s3.yml` downloads and checks by
 * SHA-256, exactly as `ci.yml` pins it for the adapter's integration test. It runs as a host
 * process on a task-owned port and data directory, so the profile can kill it (SIGKILL) and start
 * it again over the same data. Containers reach it through `host-gateway` (see stack.ts).
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, open, readFile, readdir, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { S3Client } from '../../../../app/src/adapters/outbound/object-store/client.js';
import { s3Target } from '../../../../app/src/adapters/outbound/object-store/config.js';
import { credentialChain } from '../../../../app/src/adapters/outbound/object-store/credentials.js';
import { nativeIo } from '../../../../app/src/adapters/outbound/object-store/transport.js';
import { ownedOrigin } from '../public-api.js';

export const BUCKET = 'beetle-qualification';
/** The name every container resolves to the Docker host (`extra_hosts: host-gateway`). */
export const STORE_HOST = 's3.qualification';

/**
 * The versitygw binary: an absolute, executable BEETLE_VERSITYGW. A missing or unusable binary
 * fails the profile; it never skips.
 */
export async function versitygwBinary(value: string | undefined): Promise<string> {
  assert(value && isAbsolute(value), 'BEETLE_VERSITYGW must name the pinned versitygw binary (absolute path)');
  await access(value, constants.X_OK).catch((cause: unknown) => {
    throw Error('BEETLE_VERSITYGW is not an executable file: versitygw is missing', { cause });
  });
  return value;
}

export class VersityServer {
  readonly accessKey = `beetle${randomBytes(6).toString('hex')}`;
  readonly secretKey = randomBytes(24).toString('hex');
  private child: ChildProcess | undefined;
  private starts = 0;
  private constructor(
    private readonly binary: string,
    private readonly root: string,
    readonly port: number,
  ) {}

  /** A stopped server with its own data directory under `root` and a free loopback-probed port. */
  static async create(binary: string, root: string): Promise<VersityServer> {
    await mkdir(join(root, 'data'), { mode: 0o700 });
    return new VersityServer(binary, root, Number(new URL(await ownedOrigin()).port));
  }
  /** The endpoint the backend and setup containers use. */
  get endpoint(): string {
    return `http://${STORE_HOST}:${this.port}`;
  }
  get running(): boolean {
    return this.child !== undefined && this.child.exitCode === null && this.child.signalCode === null;
  }
  /** The bucket's directory in the posix backend: object keys are paths below it. */
  get bucketDirectory(): string {
    return join(this.root, 'data', BUCKET);
  }

  /** Starts it (listening on every interface, so the Docker bridge reaches it) and waits until it answers. */
  async start(): Promise<void> {
    assert(!this.running, 'versitygw is already running');
    const log = await open(join(this.root, `versitygw-${++this.starts}.log`), 'wx', 0o600);
    try {
      this.child = spawn(this.binary, ['--port', `0.0.0.0:${this.port}`, 'posix', join(this.root, 'data')], {
        env: { PATH: process.env.PATH ?? '', ROOT_ACCESS_KEY: this.accessKey, ROOT_SECRET_KEY: this.secretKey },
        stdio: ['ignore', log.fd, log.fd],
      });
    } finally {
      await log.close();
    }
    await this.answering(30_000);
  }
  /** SIGKILL, as a store that disappears without warning; waits until the process is gone. */
  async kill(): Promise<void> {
    const child = this.child;
    if (!child || !this.running) return;
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    child.kill('SIGKILL');
    await Promise.race([exited, delay(10_000).then(() => Promise.reject(Error('versitygw did not exit')))]);
    assert.equal(await this.answers(), false, 'versitygw still answers after SIGKILL');
  }
  /** Creates the profile's bucket (path style, signed with the root credentials); an existing one is ours. */
  async createBucket(): Promise<void> {
    const io = nativeIo();
    try {
      const target = s3Target({
        bucket: BUCKET,
        endpoint: `http://127.0.0.1:${this.port}`,
        forcePathStyle: true,
        region: 'us-east-1',
        installationId: randomUUID(),
      });
      const env = { AWS_ACCESS_KEY_ID: this.accessKey, AWS_SECRET_ACCESS_KEY: this.secretKey };
      const client = new S3Client(target, credentialChain({ env, home: undefined }, io, Date.now), io);
      const signal = AbortSignal.timeout(15_000);
      const attempt = { signal, check: () => undefined, progress: () => undefined, remainingMs: () => 15_000 };
      await client.send({ method: 'PUT', key: '', accept: [200, 409] }, attempt);
    } finally {
      io.close();
    }
  }
  /** Regular files below `<bucket>/<prefix>/<below>`, at most 10,000; dot directories (server temporaries) are skipped. */
  async objects(prefix: string, below = 'published'): Promise<string[]> {
    const found: string[] = [];
    const walk = async (directory: string, key: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true }).catch(missing)) {
        if (entry.name.startsWith('.')) continue;
        const path = join(directory, entry.name);
        if (entry.isDirectory()) await walk(path, `${key}/${entry.name}`);
        else if (entry.isFile()) found.push(`${key}/${entry.name}`);
        assert(found.length <= 10_000, 'Object listing bound');
      }
    };
    await walk(join(this.bucketDirectory, prefix, below), `${prefix}/${below}`);
    return found.sort();
  }
  /** Whether this installation's marker object exists under the prefix. */
  async marker(prefix: string): Promise<boolean> {
    return stat(join(this.bucketDirectory, prefix, 'beetle-installation.json')).then(
      (info) => info.isFile(),
      () => false,
    );
  }
  /** SHA-256 of the marker object's bytes (written once, never rewritten), at most 64 KiB. */
  async markerDigest(prefix: string): Promise<string> {
    const path = join(this.bucketDirectory, prefix, 'beetle-installation.json');
    assert((await stat(path)).size <= 65_536, 'marker size bound');
    return createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  }
  private async answers(): Promise<boolean> {
    try {
      const reply = await fetch(`http://127.0.0.1:${this.port}/`, { signal: AbortSignal.timeout(2000) });
      await reply.body?.cancel();
      return true;
    } catch {
      return false;
    }
  }
  private async answering(withinMs: number): Promise<void> {
    const deadline = performance.now() + withinMs;
    while (performance.now() < deadline) {
      assert(this.running, 'versitygw exited during startup');
      if (await this.answers()) return;
      await delay(250);
    }
    throw Error('versitygw did not answer within its startup bound');
  }
}
function missing(error: unknown): never[] {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
  throw error;
}
export const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
