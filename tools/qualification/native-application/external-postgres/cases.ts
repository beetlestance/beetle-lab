/**
 * The external-postgres cases on one installation bound to PostgreSQL from setup on: a run with
 * downloads; the database killed right after a run is admitted, then started again (the backend
 * may exit and be restarted by Compose; the run must reach a terminal state and new work must
 * pass); `setup store move metadata --to local` and every artefact read from SQLite; then
 * `--to external` into a second, empty database and every artefact read again, plus a new run.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Run } from '@beetle/contracts/api';
import { failureText, writeFailureEvidence } from '../compose/evidence.js';
import { value } from '../public-api.js';
import type { Recorder } from '../external-stores/recorder.js';
import { delay } from '../external-stores/server.js';
import { artefacts, download, runParams, session, settled, startRun, suite } from '../external-stores/runs.js';
import type { Artefact, Client, Saved } from '../external-stores/runs.js';
import type { PostgresServer } from './database.js';
import { databaseStack } from './stack.js';
import type { DatabaseStack, Variant } from './stack.js';
import type { PostgresCase } from './values.js';

const FIRST = 'beetle';
const RETURN = 'beetle_return';
interface Recorded {
  readonly run: Run;
  readonly items: readonly Artefact[];
}
interface State {
  readonly stack: DatabaseStack;
  readonly server: PostgresServer;
  readonly saved: Saved;
  readonly installationId: string;
  readonly runs: Recorded[];
}

export async function postgresCases(
  images: readonly string[],
  server: (stack: DatabaseStack) => Promise<PostgresServer>,
  record: Recorder<PostgresCase>,
): Promise<void> {
  const stack = await databaseStack(images);
  record.root(stack.f.root);
  let installation: string | undefined;
  try {
    const database = await server(stack);
    const state = await record.run('fresh-install', () => freshInstall(stack, database, (id) => (installation = id)));
    await record.run('database-outage', () => databaseOutage(state));
    await record.run('move-to-local', () => moveToLocal(state));
    await record.run('move-to-postgres', () => moveToPostgres(state));
  } catch (error) {
    await writeFailureEvidence(stack.f, { script: 'external-postgres', phase: record.phase, ...failureText(error) });
    throw error;
  } finally {
    await record.cleanup(() => stack.close(installation));
  }
}

async function freshInstall(stack: DatabaseStack, server: PostgresServer, own: (id: string) => void) {
  server.createDatabase(FIRST);
  stack.use(server.url(FIRST));
  stack.compose('postgres', 'up', '-d', '--no-build');
  assert.equal(server.count(FIRST, 'beetle_installation'), 1, 'setup did not write the marker row');
  const client = await session(stack.f.origin);
  own(client.installation.id);
  const saved = await suite(client);
  const run = await settled(client, await startRun(client, saved), 120_000);
  const items = await artefacts(client, run);
  const bytes = await download(client, run, items);
  const rows = server.count(FIRST, 'runs');
  assert.equal(rows, 1, 'the run is not a row in PostgreSQL');
  const state: State = { stack, server, saved, installationId: client.installation.id, runs: [{ run, items }] };
  return { state, facts: { artefacts: items.length, bytes, runs: rows } };
}

/** SIGKILL right after a run is admitted; the database comes back and the installation reconciles. */
async function databaseOutage(state: State) {
  const { stack, server, saved, runs } = state;
  const before = stack.backend();
  const client = await session(stack.f.origin);
  const admitted = await startRun(client, saved);
  server.kill();
  await delay(15_000);
  const during = stack.health();
  await server.start();
  const after = await reconnect(stack.f.origin, 180_000);
  const killed = await terminal(after, admitted, 300_000);
  const next = await settled(after, await startRun(after, saved), 180_000);
  const items = await artefacts(after, next);
  const bytes = await download(after, next, items);
  runs.push({ run: next, items });
  const backend = stack.backend();
  const restarts = backend.id === before.id ? backend.restarts - before.restarts : -1;
  return {
    state,
    facts: { healthDuring: during.status ?? 0, stall: during.stall, restarts, killedRun: killed.state, bytes },
  };
}

/** Offline move to SQLite; every artefact and run reads back without the database. */
async function moveToLocal(state: State) {
  const { stack } = state;
  stack.compose('postgres', 'down');
  const moved = move(stack, 'postgres', 'local');
  // After the switch the operator removes BEETLE_DATABASE_URL; the local variant passes none.
  stack.compose('local', 'up', '-d', '--no-build');
  const client = await session(stack.f.origin);
  assert.equal(client.installation.id, state.installationId);
  const bytes = await readAll(client, state.runs);
  stack.compose('local', 'down');
  return { state, facts: { tables: moved.tables, rows: moved.rows, bytes } };
}

/** Back to PostgreSQL, into a second empty database; old artefacts read and a new run lands there. */
async function moveToPostgres(state: State) {
  const { stack, server, saved, runs } = state;
  server.createDatabase(RETURN);
  stack.use(server.url(RETURN));
  const moved = move(stack, 'postgres', 'external');
  stack.compose('postgres', 'up', '-d', '--no-build');
  const client = await session(stack.f.origin);
  assert.equal(client.installation.id, state.installationId);
  const bytes = await readAll(client, runs);
  const next = await settled(client, await startRun(client, saved), 120_000);
  await download(client, next, await artefacts(client, next));
  const rows = server.count(RETURN, 'runs');
  assert.equal(rows, runs.length + 2, 'the moved database does not hold every run');
  return { state, facts: { tables: moved.tables, rows: moved.rows, bytes, runs: rows } };
}

function move(stack: DatabaseStack, variant: Variant, to: 'external' | 'local') {
  const operationId = randomUUID();
  const moved = stack.setup(variant, 'store', 'move', 'metadata', '--to', to, '--operation-id', operationId);
  assert.equal(moved.status, 'moved');
  assert.equal(moved.to, to);
  assert.equal(moved.operationId, operationId);
  assert(Number.isSafeInteger(moved.tables) && moved.tables! > 0, 'the move copied no tables');
  assert(Number.isSafeInteger(moved.rows) && moved.rows! > 0, 'the move copied no rows');
  return moved;
}
async function readAll(client: Client, runs: readonly Recorded[]): Promise<number> {
  let bytes = 0;
  for (const entry of runs) bytes += await download(client, entry.run, entry.items);
  return bytes;
}
/** A session once the installation answers again (the backend may have exited and restarted). */
async function reconnect(origin: string, withinMs: number): Promise<Client> {
  const deadline = performance.now() + withinMs;
  let last: unknown;
  while (performance.now() < deadline) {
    try {
      return await session(origin);
    } catch (error) {
      last = error;
      await delay(2000);
    }
  }
  throw Error('The installation did not answer after PostgreSQL returned', { cause: last });
}
/** The run's terminal state within `withinMs`; finished, cancelled or errored all reconcile. */
async function terminal(client: Client, run: Run, withinMs: number): Promise<Run> {
  const deadline = performance.now() + withinMs;
  while (performance.now() < deadline) {
    const current = value(await client.api.getRun({ params: runParams(run) }));
    if (['finished', 'cancelled', 'errored'].includes(current.state)) return current;
    await delay(2000);
  }
  throw Error('The run admitted before the outage never reached a terminal state');
}
