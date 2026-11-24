import { expect, it } from 'vitest';
import { deleteNamespace } from '../../src/application/namespace-deletion/index.js';
import { NamespaceBlockedError } from '../../src/ports/namespace-deletion.js';
import { inputCommand, inputOptions } from './inputs-fixture.js';
import { createSuite } from './suites-fixture.js';
import { createFolder, digest, requestId, scope, seed, storageFixture, uuid } from './fixture.js';
import { command } from './fixture.js';
const fixture = storageFixture();
const organization = { kind: 'organization' as const, organizationId: uuid(1) };

it('names active workspaces with their suite and run totals on an organisation refusal', async () => {
  const metadata = await fixture.open();
  await seed(metadata);
  await metadata.namespaces.execute(command({ kind: 'createWorkspace', id: uuid(6), rootFolderId: uuid(7),
    request: { requestId: requestId(), scope: organization, name: 'Alpha' } }));
  await createSuite(metadata);
  const intent = { kind: 'organization' as const, id: uuid(1), request: { scope: { kind: 'installation' as const }, requestId: requestId(), expectedVersion: 1 } };
  const refusal = await deleteNamespace(intent, metadata.namespaceDeletions, digest).catch((error: unknown) => error);
  expect(refusal).toBeInstanceOf(NamespaceBlockedError);
  expect(refusal).toMatchObject({ code: 'conflict', reason: 'active', blockers: { workspaces: { total: 2, items: [
    { id: uuid(6), name: 'Alpha', suites: 0, runs: 0 }, { id: uuid(2), name: 'Project', suites: 1, runs: 0 }] } } });
});

it('counts direct folder contents, including input tombstones, and keeps scope checks', async () => {
  const metadata = await fixture.open(undefined, inputOptions());
  await seed(metadata);
  await seed(metadata, 20, 21, 22);
  await createFolder(metadata, 4);
  await createFolder(metadata, 5, uuid(4));
  await createSuite(metadata, 51, scope).then(() => undefined);
  await metadata.inputs.control(inputCommand({ kind: 'createInput', id: uuid(91), request: { scope, requestId: requestId(),
    name: 'rows.csv', folderId: uuid(4), sha256: 'a'.repeat(64), bytes: 1 } }));
  const intent = { kind: 'folder' as const, id: uuid(4), request: { scope, requestId: requestId(), expectedVersion: 1 } };
  await expect(deleteNamespace(intent, metadata.namespaceDeletions, digest)).rejects.toMatchObject({
    reason: 'not_empty', blockers: { contents: { folders: 1, suites: 0, inputs: 1 } } });
  const foreign = { kind: 'workspace' as const, organizationId: uuid(20), workspaceId: uuid(21) };
  await expect(metadata.namespaceDeletions.blockers({ kind: 'folder', id: uuid(4), scope: foreign })).rejects.toMatchObject({ code: 'not_found' });
  await expect(metadata.namespaceDeletions.blockers({ kind: 'folder', id: uuid(4), scope: organization })).rejects.toMatchObject({ code: 'invalid_input' });
});

it('names unfinished uploads on a workspace refusal and keeps a version conflict bare', async () => {
  const metadata = await fixture.open(undefined, inputOptions());
  await seed(metadata);
  await metadata.inputs.control(inputCommand({ kind: 'createInput', id: uuid(92), request: { scope, requestId: requestId(),
    name: 'body.json', sha256: 'b'.repeat(64), bytes: 4 } }));
  const intent = (expectedVersion: number) => ({ kind: 'workspace' as const, id: uuid(2), request: { scope: organization, requestId: requestId(), expectedVersion } });
  await expect(deleteNamespace(intent(1), metadata.namespaceDeletions, digest)).rejects.toMatchObject({ reason: 'unfinished',
    blockers: { runs: { total: 0, items: [] }, exports: { total: 0, items: [] }, uploads: { total: 1, items: [{ id: uuid(92), name: 'body.json', state: 'staging' }] } } });
  const stale = await deleteNamespace(intent(2), metadata.namespaceDeletions, digest).catch((error: unknown) => error);
  expect(stale).not.toBeInstanceOf(NamespaceBlockedError);
  expect(stale).toMatchObject({ code: 'conflict' });
});
