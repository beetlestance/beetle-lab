/**
 * One qualification installation run through the source `docker-compose.yml` plus the stores
 * overlay, as an operator would run it with PostgreSQL metadata. Two variants share the project,
 * home and port: `postgres` passes `BEETLE_DATABASE_URL` for the database currently chosen with
 * `use`, `local` passes none. A third override resolves DATABASE_HOST to the Docker host for
 * setup and the backend.
 */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fixture } from '../compose/fixture.js';
import type { Fixture } from '../compose/fixture.js';
import { composeProcesses } from '../compose/process.js';
import { captureContainers, cleanup } from '../compose/evidence.js';
import { backendHealth } from '../external-stores/stack.js';
import type { SetupReply } from '../external-stores/stack.js';
import { DATABASE_HOST } from './database.js';
import type { BackendState } from './restart.js';

export type Variant = 'local' | 'postgres';
export interface DatabaseReply extends SetupReply {
  readonly tables?: number;
  readonly rows?: number;
}
type Processes = ReturnType<typeof composeProcesses>;

/** The harness's own environment never carries database settings: only the `postgres` variant does. */
export function dropDatabaseEnvironment(): number {
  const dropped = Object.keys(process.env).filter((name) => /^(?:BEETLE_DATABASE_|PG[A-Z]+$)/u.test(name));
  for (const name of dropped) delete process.env[name];
  return dropped.length;
}

export async function databaseStack(images: readonly string[]) {
  // A handful of runs per installation, each one /ready and one /work request.
  const f = await fixture([...images], 64);
  const hosts = join(f.root, 'stores-host.json');
  const extra = { extra_hosts: [`${DATABASE_HOST}:host-gateway`] };
  await writeFile(hosts, JSON.stringify({ services: { setup: extra, backend: extra } }), { mode: 0o600 });
  const args = [
    ...['compose', '--project-name', f.project, '--env-file', join(f.root, 'compose.env')],
    ...['--file', resolve('docker-compose.yml'), '--file', resolve('compose.stores.yml')],
    ...['--file', join(f.root, 'target.json'), '--file', hosts],
  ];
  const local = composeProcesses(f.context, args, f.root);
  const bound = new Map<string, Processes>();
  let url: string | undefined;
  const processes = (variant: Variant): Processes => {
    if (variant === 'local') return local;
    assert(url, 'no database chosen for the postgres variant');
    const existing = bound.get(url) ?? composeProcesses(f.context, args, f.root, { BEETLE_DATABASE_URL: url });
    bound.set(url, existing);
    return existing;
  };
  return {
    f,
    /** The override that resolves DATABASE_HOST to the Docker host for setup and the backend. */
    hosts,
    /** The database URL the `postgres` variant passes from now on. */
    use(databaseUrl: string): void {
      url = databaseUrl;
    },
    compose: (variant: Variant, ...command: string[]) => processes(variant).compose(...command),
    /** `docker compose run --rm --no-deps setup <args>`: its last JSON line. */
    setup(variant: Variant, ...setupArgs: string[]): DatabaseReply {
      // A move (copy and verify of every table) takes minutes on a small runner.
      const output = processes(variant).composeWithin(600_000, 'run', '--rm', '--no-deps', 'setup', ...setupArgs);
      const line = output
        .split('\n')
        .filter((row) => row.startsWith('{'))
        .at(-1);
      assert(line, 'setup printed no result');
      return JSON.parse(line) as DatabaseReply;
    },
    /** The backend's `/healthz`, or null fields while no backend container runs. */
    health(): { status: number | null; stall: string | null } {
      try {
        return backendHealth(f, local.compose);
      } catch {
        return { status: null, stall: null };
      }
    },
    /** The backend container's ID and restart count. */
    backend(): { id: string; restarts: number } {
      const id = local.compose('ps', '-q', 'backend');
      assert.match(id, /^[a-f0-9]{64}$/);
      const restarts = Number(f.docker.run(['inspect', '--format', '{{.RestartCount}}', id]));
      assert(Number.isSafeInteger(restarts));
      return { id, restarts };
    },
    /** The backend's container, restart count, running flag and health status; null without one. */
    backendState(): BackendState | null {
      const id = local.compose('ps', '-q', 'backend');
      if (!/^[a-f0-9]{64}$/.test(id)) return null;
      const format =
        '{{.RestartCount}} {{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}';
      const [restarts, running, health] = f.docker.run(['inspect', '--format', format, id]).split(' ');
      const count = Number(restarts);
      assert(Number.isSafeInteger(count) && /^[a-z]{1,16}$/.test(health ?? ''));
      return { id, restarts: count, running: running === 'true', health: health! };
    },
    async close(installation: string | undefined): Promise<unknown> {
      const captured = await captureContainers(f);
      return cleanup({ ...f, compose: local.compose } satisfies Fixture, installation, captured);
    },
  };
}
export type DatabaseStack = Awaited<ReturnType<typeof databaseStack>>;
