/**
 * One qualification installation run through the source `docker-compose.yml` plus the stores
 * overlay (`compose.stores.yml`), as an operator with a release download would run it. Two
 * variants share the project, home and port: `s3` passes the BEETLE_S3_* settings and the
 * versitygw credentials to Compose (the overlay forwards them to setup and the backend), `local`
 * passes none. A third override resolves STORE_HOST to the Docker host for setup and the backend.
 */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fixture } from '../compose/fixture.js';
import type { Fixture } from '../compose/fixture.js';
import { composeProcesses } from '../compose/process.js';
import { captureContainers, cleanup } from '../compose/evidence.js';
import { BUCKET, STORE_HOST } from './server.js';
import type { VersityServer } from './server.js';

export type Variant = 'local' | 's3';
export interface SetupReply {
  readonly status: string;
  readonly operationId?: string;
  /** The command that starts the previous release, on a `rolled_back` result. */
  readonly restore?: string;
  readonly to?: string;
  readonly artefacts?: number;
  readonly bytes?: number;
}
export interface StoreStack {
  readonly f: Fixture;
  readonly prefix: string;
  /** The override that resolves STORE_HOST to the Docker host for setup and the backend. */
  readonly hosts: string;
  /** The `s3` variant's settings: what an operator passes to Compose for this bucket and prefix. */
  readonly settings: Readonly<Record<string, string>>;
  /** Compose with this variant's environment and the overlay. */
  compose(variant: Variant, ...command: string[]): string;
  /** `docker compose run --rm --no-deps setup <args>`: its last JSON line. */
  setup(variant: Variant, ...args: string[]): SetupReply;
  /** The backend's own `/healthz`, read inside its container. */
  backendHealth(): { status: number | null; stall: string | null };
  /** The backend container's ID and restart count. */
  backend(): { id: string; restarts: number };
  /** Saves container evidence, then stops and removes everything the project owns. */
  close(installation: string | undefined): Promise<unknown>;
}
/**
 * The harness's own environment never carries store settings or AWS credentials: only the `s3`
 * variant passes the profile's own, so `local` really runs without them.
 */
export function dropStoreEnvironment(): string[] {
  const dropped = Object.keys(process.env).filter((name) => /^(?:BEETLE_S3_|AWS_)/u.test(name));
  for (const name of dropped) delete process.env[name];
  return dropped;
}

export async function storeStack(images: readonly string[], server: VersityServer, prefix: string) {
  // Six runs at most per installation, each one /ready and one /work request.
  const f = await fixture([...images], 64);
  const hosts = join(f.root, 'stores-host.json');
  const extra = { extra_hosts: [`${STORE_HOST}:host-gateway`] };
  await writeFile(hosts, JSON.stringify({ services: { setup: extra, backend: extra } }), { mode: 0o600 });
  const args = [
    ...['compose', '--project-name', f.project, '--env-file', join(f.root, 'compose.env')],
    ...['--file', resolve('docker-compose.yml'), '--file', resolve('compose.stores.yml')],
    ...['--file', join(f.root, 'target.json'), '--file', hosts],
  ];
  const s3 = s3Settings(server, prefix);
  const processes = {
    local: composeProcesses(f.context, args, f.root),
    s3: composeProcesses(f.context, args, f.root, s3),
  };
  const stack: StoreStack = {
    f,
    prefix,
    hosts,
    settings: s3,
    compose: (variant, ...command) => processes[variant].compose(...command),
    setup(variant, ...setupArgs) {
      // A store move or an upgrade (backup, migration and the candidate's health check) takes minutes.
      const output = processes[variant].composeWithin(600_000, 'run', '--rm', '--no-deps', 'setup', ...setupArgs);
      const line = output
        .split('\n')
        .filter((row) => row.startsWith('{'))
        .at(-1);
      assert(line, 'setup printed no result');
      return JSON.parse(line) as SetupReply;
    },
    backendHealth: () => backendHealth(f, processes.local.compose),
    backend() {
      const id = processes.local.compose('ps', '-q', 'backend');
      assert.match(id, /^[a-f0-9]{64}$/);
      const restarts = Number(f.docker.run(['inspect', '--format', '{{.RestartCount}}', id]));
      assert(Number.isSafeInteger(restarts));
      return { id, restarts };
    },
    async close(installation) {
      const captured = await captureContainers(f);
      // The overlay's `stores` network belongs to the project; `down` removes it only with the overlay.
      return cleanup({ ...f, compose: processes.local.compose }, installation, captured);
    },
  };
  return stack;
}

/** The store settings and the server's credentials, as the overlay forwards them. */
function s3Settings(server: VersityServer, prefix: string): Record<string, string> {
  return {
    BEETLE_S3_BUCKET: BUCKET,
    BEETLE_S3_ENDPOINT: server.endpoint,
    BEETLE_S3_REGION: 'us-east-1',
    BEETLE_S3_PREFIX: prefix,
    BEETLE_S3_FORCE_PATH_STYLE: 'true',
    AWS_ACCESS_KEY_ID: server.accessKey,
    AWS_SECRET_ACCESS_KEY: server.secretKey,
  };
}

const healthProgram =
  "fetch('http://127.0.0.1:4311/healthz',{signal:AbortSignal.timeout(3000)}).then(async r=>{const t=await r.text();let b={};try{b=t.length<=2048?JSON.parse(t):{}}catch{}console.log(JSON.stringify({status:r.status,stall:typeof b.stall==='string'?b.stall:null}))}).catch(()=>console.log(JSON.stringify({status:null,stall:null})));";
/** The backend's `/healthz` status and stall, read inside its container. */
export function backendHealth(f: Fixture, compose: (...command: string[]) => string) {
  const id = compose('ps', '-q', 'backend');
  assert.match(id, /^[a-f0-9]{64}$/, 'no backend container');
  const read = f.docker.json<{ status: unknown; stall: unknown }>([
    ...['exec', '--user', '1000:1000', id, 'node', '-e', healthProgram],
  ]);
  return {
    status: typeof read.status === 'number' ? read.status : null,
    stall: typeof read.stall === 'string' ? read.stall.slice(0, 64) : null,
  };
}
