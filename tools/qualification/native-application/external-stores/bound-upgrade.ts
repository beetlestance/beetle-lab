/**
 * The upgrade of an installation already bound to an operator's store, shared by external-s3 and
 * external-postgres. The source release (source-release.ts) is installed from its own
 * `docker-compose.yml` and `compose.stores.yml` with the store's settings, so its own fresh setup
 * binds the store; one run, every artefact read.
 *
 * `bound-upgrade-rollback`: `setup upgrade` to the candidate (the store preflight, backup,
 * migration and fenced health check), `rollback` before activation, then the source release
 * started again from its own files: the same installation, every artefact read, the binding as it
 * was, and a new run held by the store.
 * `bound-upgrade`: prepare again, `activate`, start the candidate: the same installation, every
 * artefact read, the binding the store's (a PostgreSQL upgrade binds its verified schema copy), a
 * new run held by the store.
 */
import assert from 'node:assert/strict';
import type { Run } from '@beetle/contracts/api';
import type { Fixture } from '../compose/fixture.js';
import { captureContainers, failureText, writeFailureEvidence } from '../compose/evidence.js';
import type { Recorder } from './recorder.js';
import { artefacts, download, session, settled, startRun, suite } from './runs.js';
import type { Artefact, Client, Saved } from './runs.js';
import type { ReleaseStack } from './source-stack.js';
import type { SetupReply } from './stack.js';

/** Both profiles list these last, in this order (values.ts, ../external-postgres/values.ts). */
export type BoundCase = 'bound-upgrade-rollback' | 'bound-upgrade';
export interface Recorded {
  readonly run: Run;
  readonly items: readonly Artefact[];
}
/** One installation bound to the store, served by the source release or the candidate. */
export interface BoundStore {
  readonly f: Fixture;
  readonly script: string;
  /**
   * The source release's own files with the store's settings, resolved inside the first case so a
   * source that cannot bind the store fails that case (source-release.ts), never the profile's others.
   */
  openSource(): Promise<SourceStack>;
  /** The candidate's Compose with the store's settings and the overlay. */
  compose(...command: string[]): string;
  /** The candidate's `setup` with the store's settings: its last JSON line. */
  setup(...args: string[]): SetupReply;
  /**
   * The binding as the store records it (the marker's digest, the marker row's installation);
   * `operationId` names the activated upgrade, whose binding the store may record anew.
   */
  binding(operationId?: string): Promise<string>;
  /**
   * Store-side proof that the store holds every run's results; returns the count it found.
   * `operationId` names the activated upgrade: the candidate serves and binds what it names.
   */
  holds(client: Client, runs: readonly Recorded[], operationId?: string): Promise<number>;
  /** Saves container evidence, then stops and removes everything the project owns. */
  close(installation: string | undefined): Promise<unknown>;
}
export type SourceStack = ReleaseStack & { readonly version: string };
interface Bound {
  readonly store: BoundStore;
  readonly source: SourceStack;
  readonly installationId: string;
  readonly saved: Saved;
  readonly binding: string;
  readonly rolledBack: string;
  readonly runs: Recorded[];
}

export async function boundUpgradeCases(store: BoundStore, record: Recorder<BoundCase>): Promise<void> {
  record.root(store.f.root);
  let installation: string | undefined;
  let source: SourceStack | undefined;
  try {
    const state = await record.run('bound-upgrade-rollback', async () => {
      source = await store.openSource();
      return rolledBack(store, source, (id) => (installation = id));
    });
    await record.run('bound-upgrade', () => activated(state));
  } catch (error) {
    await writeFailureEvidence(store.f, { script: store.script, phase: record.phase, ...failureText(error) });
    throw error;
  } finally {
    await record.cleanup(async () => {
      // Both releases share one project: capture before the source file's `down` removes them.
      await captureContainers(store.f);
      let sourceDown: unknown;
      try {
        source?.compose('down');
      } catch (error) {
        sourceDown = error;
      }
      await store.close(installation);
      if (sourceDown) throw sourceDown;
    });
  }
}

/** The source release bound by its own setup, a prepare rolled back, and the source serving again. */
async function rolledBack(store: BoundStore, source: SourceStack, own: (id: string) => void) {
  source.pull();
  source.compose('up', '-d', '--no-build');
  const before = await session(store.f.origin);
  own(before.installation.id);
  const saved = await suite(before);
  const runs = [await recorded(before, saved)];
  await readAll(before, runs);
  const binding = await store.binding();
  await store.holds(before, runs);
  source.compose('down');

  const prepared = store.setup('upgrade');
  assert.equal(prepared.status, 'awaiting_activation');
  assert(prepared.operationId, 'prepare printed no operation');
  const rolled = store.setup('upgrade', 'rollback');
  assert.equal(rolled.status, 'rolled_back');
  assert.equal(rolled.operationId, prepared.operationId);
  assert(rolled.restore, 'the rollback named no way back to the previous release');

  source.compose('up', '-d', '--no-build');
  const restored = await session(store.f.origin);
  assert.equal(restored.installation.id, before.installation.id);
  const bytes = await readAll(restored, runs);
  assert.equal(await store.binding(), binding, 'the rollback changed the store binding');
  runs.push(await recorded(restored, saved));
  const held = await store.holds(restored, runs);
  source.compose('down');
  const state: Bound = {
    store,
    source,
    installationId: before.installation.id,
    saved,
    binding,
    rolledBack: prepared.operationId,
    runs,
  };
  return { state, facts: { source: source.version, runs: runs.length, bytes, held } };
}

/** Prepare again, activate from the host, and the candidate serving the bound installation. */
async function activated(state: Bound) {
  const { store, saved, runs } = state;
  const prepared = store.setup('upgrade');
  assert.equal(prepared.status, 'awaiting_activation');
  assert(prepared.operationId, 'prepare printed no operation');
  assert.notEqual(prepared.operationId, state.rolledBack);
  assert.equal(store.setup('upgrade', 'activate').status, 'activated');
  store.compose('up', '-d', '--no-build');
  const after = await session(store.f.origin);
  assert.equal(after.installation.id, state.installationId);
  const bytes = await readAll(after, runs);
  assert.equal(await store.binding(prepared.operationId), state.binding, 'the upgrade changed the store binding');
  runs.push(await recorded(after, saved));
  const held = await store.holds(after, runs, prepared.operationId);
  store.compose('down');
  return { state, facts: { source: state.source.version, runs: runs.length, bytes, held } };
}

async function recorded(client: Client, saved: Saved): Promise<Recorded> {
  const run = await settled(client, await startRun(client, saved), 120_000);
  return { run, items: await artefacts(client, run) };
}
async function readAll(client: Client, runs: readonly Recorded[]): Promise<number> {
  let bytes = 0;
  for (const entry of runs) bytes += await download(client, entry.run, entry.items);
  return bytes;
}
