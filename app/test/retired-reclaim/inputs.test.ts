import { expect, it } from 'vitest';
import type { InputRecord } from '../../src/ports/inputs.js';
import type { Metadata } from '../../src/adapters/outbound/sqlite/index.js';
import { prepareNamespaceDeletion } from '../../src/application/namespace-deletion/index.js';
import { createInput, inputOptions, transition, trustedPublish } from '../storage/inputs-fixture.js';
import { digest, requestId, scope, seed, storageFixture } from '../storage/fixture.js';
import { append, createSuite, request } from '../storage/suites-fixture.js';
import { requestedAt } from './fixture.js';

const fixture = storageFixture();

async function published(metadata: Metadata, id: number, bytes: number): Promise<InputRecord> {
  return trustedPublish(metadata, (await metadata.inputs.control(createInput(id, bytes))) as InputRecord);
}
/** One saved revision whose dataset names the input, so it is pinned for good. */
async function pinByRevision(metadata: Metadata, input: InputRecord): Promise<void> {
  const suite = await createSuite(metadata, 50);
  const body = request(suite.version);
  body.config.datasets = [
    { id: 'data', kind: 'json', selection: 'byVu', input: { id: input.id, sha256: input.sha256, bytes: input.bytes } },
  ];
  await append(metadata, suite, 60, body);
}
async function retire(metadata: Metadata): Promise<void> {
  const command = prepareNamespaceDeletion(
    {
      kind: 'workspace',
      id: scope.workspaceId,
      request: {
        scope: { kind: 'organization', organizationId: scope.organizationId },
        requestId: requestId(),
        expectedVersion: 1,
      },
    },
    digest,
  );
  await metadata.namespaceDeletions.delete(command);
}
async function pass(metadata: Metadata, limit: number): Promise<number> {
  let turns = 0;
  let cursor: string | undefined;
  do {
    const page = await metadata.outputDeletions.reclaimRetired({ limit, requestedAt, ...(cursor ? { cursor } : {}) });
    cursor = page.nextCursor ?? undefined;
    turns++;
  } while (cursor !== undefined && turns < 100);
  return turns;
}

it('begins deletion of every input of a retired workspace, revision-pinned and failed ones too (decision 056)', async () => {
  const metadata = await fixture.open(fixture.path(), inputOptions());
  await seed(metadata);
  const pinned = await published(metadata, 90, 12);
  const unused = await published(metadata, 91, 7);
  const broken = await published(metadata, 92, 5);
  const failed = await metadata.inputs.advance({
    kind: 'failInput',
    key: { scope, id: broken.id },
    expectedVersion: broken.version,
    reason: 'integrity',
  });
  await pinByRevision(metadata, pinned);
  expect((await metadata.inputs.get({ scope, id: pinned.id })).usedByCount).toBe(1);
  // A live workspace still refuses to delete a pinned input.
  await expect(metadata.inputs.control(transition(pinned, 'deleteInput'))).rejects.toMatchObject({
    code: 'protected_dependency',
  });
  const before = (await metadata.inputs.storage()).chargedBytes;
  await retire(metadata);
  expect(await pass(metadata, 2)).toBeGreaterThan(1);
  await pass(metadata, 32);
  const rows = await metadata.inputs.recovery({ limit: 16, mode: 'pending' });
  expect(rows.items.map((item) => item.id).sort()).toEqual([pinned.id, unused.id, failed.id].sort());
  expect(rows.items.every((item) => item.state === 'deleting')).toBe(true);
  expect((await metadata.inputs.storage()).chargedBytes).toBe(before + 2048);
  for (const item of rows.items)
    await metadata.inputs.advance({
      kind: 'deleteInputBytes',
      key: { scope, id: item.id },
      expectedVersion: item.version,
    });
  expect((await metadata.inputs.storage()).chargedBytes).toBe(before + 2048 - 24);
  await fixture.close(metadata);
});
