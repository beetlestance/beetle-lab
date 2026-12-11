import { expect, it } from 'vitest';
import type { InputRecord } from '../../src/ports/inputs.js';
import { createInput, inputOptions, trustedPublish } from './inputs-fixture.js';
import { storageFixture, seed, scope } from './fixture.js';
import { append, createSuite, request } from './suites-fixture.js';
import { corruptRow } from './corrupt-row-fixture.js';
import { rawConnection } from './raw-connection-fixture.js';

const fixture = storageFixture();

/** One published input pinned by one revision; the pin row and its maintained count are then stored. */
async function pinnedInput(path: string): Promise<InputRecord> {
  const metadata = await fixture.open(path, inputOptions());
  await seed(metadata);
  const input = await trustedPublish(metadata, (await metadata.inputs.control(createInput())) as InputRecord);
  const suite = await createSuite(metadata, 50);
  const body = request(suite.version);
  body.config.datasets = [
    { id: 'data', kind: 'json', selection: 'byVu', input: { id: input.id, sha256: input.sha256, bytes: input.bytes } },
  ];
  await append(metadata, suite, 60, body);
  expect((await metadata.inputs.usage({ key: { scope, id: input.id }, limit: 2 })).total).toBe(1);
  await fixture.close(metadata);
  return input;
}

it.each([
  ['a count below its retained pins', 'input_usage_counts', 'UPDATE input_usage_counts SET revisions=0'],
  ['a negative count', 'input_usage_counts', 'UPDATE input_usage_counts SET revisions=-1'],
  ['a pinned revision ordinal that is not a count', 'suite_revisions', 'UPDATE suite_revisions SET ordinal=-1'],
  ['a pinned suite name that is empty', 'suites', "UPDATE suites SET name=''"],
])('refuses revision input pins with %s on the usage read', async (_name, table, sql) => {
  const path = fixture.path();
  const input = await pinnedInput(path);
  const db = rawConnection(path);
  try {
    corruptRow(db, table, sql);
  } finally {
    db.close();
  }
  const metadata = await fixture.open(path, inputOptions());
  await expect(metadata.inputs.usage({ key: { scope, id: input.id }, limit: 2 })).rejects.toMatchObject({
    code: 'unavailable',
  });
});
