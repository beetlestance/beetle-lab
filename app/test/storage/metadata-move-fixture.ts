import type { Client } from 'pg';
import type { Suite } from '@beetle/contracts/api';
import type { Metadata, MetadataOptions } from '../../src/adapters/outbound/sqlite/index.js';
import { prepareRunNoteCommand } from '../../src/application/runs/index.js';
import { adminClient, POSTGRES_URL } from '../metadata-conformance/dialects.js';
import {
  command,
  createFolder,
  digest,
  observation,
  requestId,
  scope,
  seed,
  settingsFixture,
  uuid,
} from './fixture.js';
import { append, suiteCommand } from './suites-fixture.js';
import { runCommand, runOptions } from './runs-fixture.js';

/**
 * Synthetic metadata for the store move (plan P6): nested folders (the self-referencing key), a
 * suite in a folder with a revision, a queued run with its attempt, intents and outbox, and a run
 * note, so the history grams of names and notes are populated too.
 */
export async function populate(metadata: Metadata, options: { run?: boolean } = {}): Promise<void> {
  await seed(metadata);
  await createFolder(metadata, 40, uuid(3), scope, 'Payments');
  await createFolder(metadata, 41, uuid(40), scope, 'Cards');
  await createFolder(metadata, 42, uuid(41), scope, 'Refunds');
  const suite = (await metadata.suites.execute(
    suiteCommand({
      kind: 'createSuite',
      id: uuid(50),
      request: { scope, requestId: requestId(), name: 'Checkout', folderId: uuid(42) },
    }),
  )) as Suite;
  const revision = await append(metadata, suite);
  await metadata.namespaces.execute(
    command({
      kind: 'patchFolder',
      id: uuid(41),
      request: { requestId: requestId(), scope, expectedVersion: 1, name: 'Credit cards' },
    }),
  );
  // A queued run is unfinished work: the cold inspection blocks a move until it ends.
  if (options.run === false) return;
  const run = await metadata.runs.execute(runCommand(revision.id, 70));
  await metadata.runs.setNote(
    prepareRunNoteCommand(
      {
        kind: 'setRunNote',
        updatedAt: '2026-11-11T00:00:00.000Z',
        id: run.id,
        request: { scope, requestId: requestId(), expectedNoteVersion: 0, note: 'Warm cache baseline' },
      },
      digest,
    ),
  );
}

/** `openMetadata` options for an installation's own file: the storage fixture's settings under its ID. */
export function installationOptions(installationId: string): Omit<MetadataOptions, 'path' | 'workerUrl'> {
  const fixture = settingsFixture();
  fixture.chain.installation.values.pool.storageBytes = 10_000_000;
  fixture.runtime.pool.storageBytes = 10_000_000;
  return {
    installation: { ...fixture.chain.installation, id: installationId },
    runtime: observation(fixture.runtime),
    ...runOptions(),
  };
}

let databases = 0;
/** An empty database on the test server, for setup or a move to create the schema in. */
export async function emptyDatabase(prefix = 'beetle_move'): Promise<string> {
  if (!POSTGRES_URL) throw new Error('BEETLE_TEST_POSTGRES_URL is not set');
  const name = `${prefix}_${process.pid}_${Date.now().toString(36)}_${++databases}`;
  const admin = await adminClient();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  return name;
}

/** Relations and functions in the database's public schema: 0 for an untouched database. */
export async function objectCount(database: string): Promise<number> {
  const client: Client = await adminClient(database);
  try {
    const result = await client.query(
      `SELECT (SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace)
        + (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace) AS n`,
    );
    return Number((result.rows[0] as { n: string }).n);
  } finally {
    await client.end();
  }
}

/** The conformance helpers the installer's tests share (one approved test import, `tools/installation-boundaries.ts`). */
export { adminClient, dropDatabase, POSTGRES_URL, requirePostgresInCi } from '../metadata-conformance/dialects.js';
export { scope } from './fixture.js';
export { workerBundle } from '../../../tools/fixtures/worker-bundles.js';
