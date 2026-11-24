import { expect, it } from 'vitest';
import type { InputRecord } from '../../src/ports/inputs.js';
import { METADATA_SCHEMA_VERSION } from '../../src/adapters/outbound/sqlite/schema.js';
import { migration044 } from '../../src/adapters/outbound/sqlite/migration044.js';
import { createInput, inputCommand, inputOptions, trustedPublish } from './inputs-fixture.js';
import { storageFixture, seed, scope, uuid, requestId } from './fixture.js';
import { rawConnection } from './raw-connection-fixture.js';

const fixture = storageFixture();
const rename = (input: InputRecord, name: string, identity = requestId(), owner = input.scope) =>
  inputCommand({ kind: 'renameInput', id: input.id, request: { scope: owner, requestId: identity, expectedVersion: input.version, name } });

it('renames only a published input, as a receipt-first versioned mutation', async () => {
  const path = fixture.path(); let metadata = await fixture.open(path, inputOptions()); await seed(metadata);
  const staging = await metadata.inputs.control(createInput(90)) as InputRecord;
  await expect(metadata.inputs.control(rename(staging, 'early.csv'))).rejects.toMatchObject({ code: 'conflict' });
  const published = await trustedPublish(metadata, await metadata.inputs.get({ scope, id: staging.id }));
  const command = rename(published, ' users.csv ');
  const renamed = await metadata.inputs.control(command) as InputRecord;
  expect(renamed).toMatchObject({ id: published.id, name: 'users.csv', version: published.version + 1, state: 'published',
    sha256: published.sha256, bytes: published.bytes, publishedAt: published.publishedAt });
  await fixture.close(metadata); metadata = await fixture.open(path, { ...inputOptions(), runtime: null });
  expect(await metadata.inputs.control(command)).toEqual(renamed);
  await expect(metadata.inputs.control({ ...rename(published, 'other.csv', command.request.requestId) })).rejects.toMatchObject({ code: 'conflict' });
  await expect(metadata.inputs.control(rename(published, 'stale.csv'))).rejects.toMatchObject({ code: 'conflict' });
  const foreign = { ...scope, workspaceId: uuid(77) };
  await expect(metadata.inputs.control(rename(renamed, 'x.csv', requestId(), foreign))).rejects.toMatchObject({ code: 'not_found' });
  const twice = await metadata.inputs.control(rename(renamed, 'users.csv')) as InputRecord;
  expect(twice).toMatchObject({ name: 'users.csv', version: renamed.version + 1 });
  expect(await metadata.inputs.get({ scope, id: published.id })).toMatchObject({ name: 'users.csv', version: twice.version });
  await fixture.close(metadata);
});

it('migration 044 lets SQL change a name only in the published to published transition', async () => {
  const path = fixture.path(); const metadata = await fixture.open(path, inputOptions()); await seed(metadata);
  const staging = await metadata.inputs.control(createInput(91)) as InputRecord;
  const published = await trustedPublish(metadata, await metadata.inputs.control(createInput(92)) as InputRecord);
  await fixture.close(metadata);
  const db = rawConnection(path);
  try {
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(METADATA_SCHEMA_VERSION);
    expect(METADATA_SCHEMA_VERSION).toBeGreaterThanOrEqual(44);
    expect(migration044).toContain('PRAGMA user_version=44;');
    const update = (sql: string, id: string, ...args: (string | number)[]) => () => db.prepare(sql).run(...args, id);
    expect(update("UPDATE input_blobs SET name='x',version=version+1 WHERE id=?", staging.id)).toThrow('immutable input');
    expect(update("UPDATE input_blobs SET name='x',version=version+1,state='failed',reason='io' WHERE id=?", published.id)).toThrow('immutable input');
    expect(update("UPDATE input_blobs SET name='x',version=version+1,published_at=? WHERE id=?", published.id, '2026-01-01T00:00:00.000Z')).toThrow();
    expect(update("UPDATE input_blobs SET name='x',version=version+2 WHERE id=?", published.id)).toThrow('input version');
    expect(update("UPDATE input_blobs SET name='x',version=version+1,sha256=? WHERE id=?", published.id, 'b'.repeat(64))).toThrow('immutable input');
    expect(update("UPDATE input_blobs SET name='x',version=version+1,offset=0 WHERE id=?", published.id)).toThrow('input transition');
    update("UPDATE input_blobs SET name='renamed.csv',version=version+1 WHERE id=?", published.id)();
    expect(db.prepare('SELECT name,version FROM input_blobs WHERE id=?').get(published.id)).toEqual({ name: 'renamed.csv', version: published.version + 1 });
  } finally { db.close(); }
});
