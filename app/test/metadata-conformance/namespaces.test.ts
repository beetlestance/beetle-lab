import { describe, expect, it } from 'vitest';
import type { Folder } from '@beetle/contracts/api';
import { validateApi } from '@beetle/contracts/api';
import { command, createFolder, requestId, scope, seed, settingsCommand, uuid } from '../storage/fixture.js';
import { DIALECTS, dialectFixture, requirePostgresInCi } from './dialects.js';

requirePostgresInCi();
describe.each(DIALECTS)('namespaces conform on %s', (dialect) => {
  const fixture = dialectFixture(dialect);

  it('creates an organization, a workspace with its root and settings rows, and reads them back', async () => {
    const metadata = await fixture.open();
    const { organization, workspace } = await seed(metadata);
    expect(validateApi('Organization', organization).ok).toBe(true);
    const root = await metadata.get({ kind: 'folder', scope, id: workspace.rootFolderId });
    expect(root).toMatchObject({ parentFolderId: null, displayPath: ['Project'] });
    expect(await metadata.getSettings(workspace.scope)).toMatchObject({ version: 1, overrides: {} });
    expect(await metadata.getSettings(scope)).toMatchObject({ version: 1, overrides: {} });
    expect((await metadata.list({ kind: 'folder', scope, parentFolderId: uuid(3), limit: 100 })).items).toEqual([]);
  });

  it('replays a create by its receipt after a restart and refuses changed intent', async () => {
    const path = fixture.path();
    let metadata = await fixture.open(path);
    const first = command({ kind: 'createOrganization', id: uuid(1), request: {
      requestId: requestId(), scope: { kind: 'installation' }, name: 'Team', slug: 'team' } });
    const organization = await metadata.namespaces.execute(first);
    await expect(metadata.namespaces.execute({ ...first, id: uuid(50) })).resolves.toEqual(organization);
    await fixture.close(metadata);
    metadata = await fixture.open(path);
    await expect(metadata.namespaces.execute({ ...first, id: uuid(51) })).resolves.toEqual(organization);
    const changed = command({ ...first, request: { ...first.request, name: 'Changed' } });
    await expect(metadata.namespaces.execute(changed)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('refuses folded name and slug duplicates with their own codes', async () => {
    const metadata = await fixture.open();
    await seed(metadata);
    const folder = await createFolder(metadata, 4, uuid(3), scope, ' Test ');
    await expect(createFolder(metadata, 5, uuid(3), scope, 'ＴＥＳＴ')).rejects.toMatchObject({ code: 'folder_name_conflict' });
    await expect(createFolder(metadata, 6, uuid(22))).rejects.toMatchObject({ code: 'not_found' });
    await expect(metadata.namespaces.execute(command({ kind: 'createWorkspace', id: uuid(7), rootFolderId: uuid(8), request: {
      requestId: requestId(), scope: { kind: 'organization', organizationId: uuid(1) }, name: 'ＰＲＯＪＥＣＴ' } })))
      .rejects.toMatchObject({ code: 'workspace_name_conflict' });
    await expect(metadata.namespaces.execute(command({ kind: 'createOrganization', id: uuid(9), request: {
      requestId: requestId(), scope: { kind: 'installation' }, name: 'Other', slug: 'org-1' } })))
      .rejects.toMatchObject({ code: 'organization_slug_conflict' });
    expect(await metadata.get({ kind: 'folder', scope, id: folder.id })).toMatchObject({ name: 'Test' });
  });

  it('moves and renames folders with versions, derived paths and no cycles', async () => {
    const metadata = await fixture.open();
    await seed(metadata);
    const a = await createFolder(metadata, 4);
    const b = await createFolder(metadata, 5);
    const child = await createFolder(metadata, 6, a.id);
    await metadata.namespaces.execute(command({ kind: 'patchFolder', id: a.id,
      request: { requestId: requestId(), scope, expectedVersion: 1, parentFolderId: b.id } }));
    await expect(metadata.namespaces.execute(command({ kind: 'patchFolder', id: b.id,
      request: { requestId: requestId(), scope, expectedVersion: 1, parentFolderId: child.id } }))).rejects.toMatchObject({ code: 'invalid_value' });
    expect((await metadata.get({ kind: 'folder', scope, id: child.id }) as Folder).displayPath)
      .toEqual(['Project', 'Folder 5', 'Folder 4', 'Folder 6']);
    await expect(metadata.namespaces.execute(command({ kind: 'patchFolder', id: a.id, request: {
      requestId: requestId(), scope, expectedVersion: 1, name: 'stale' } }))).rejects.toMatchObject({ code: 'conflict' });
    await metadata.namespaces.execute(command({ kind: 'patchFolder', id: b.id, request: {
      requestId: requestId(), scope, expectedVersion: 1, name: 'Renamed' } }));
    expect(await metadata.get({ kind: 'folder', scope, id: child.id })).toMatchObject({ displayPath: ['Project', 'Renamed', 'Folder 4', 'Folder 6'] });
  });

  it('enforces the folder depth limit, moved descendants included', async () => {
    const metadata = await fixture.open();
    await seed(metadata);
    let parent = uuid(3);
    for (let i = 4; i <= 10; i++) parent = (await createFolder(metadata, i, parent)).id;
    await expect(createFolder(metadata, 11, parent)).rejects.toMatchObject({ code: 'folder_depth' });
    const branch = await createFolder(metadata, 12);
    await createFolder(metadata, 13, branch.id);
    await expect(metadata.namespaces.execute(command({ kind: 'patchFolder', id: branch.id, request: {
      requestId: requestId(), scope, expectedVersion: 1, parentFolderId: uuid(9) } }))).rejects.toMatchObject({ code: 'folder_depth' });
  });

  it('pages folders with a cursor in id order', async () => {
    const metadata = await fixture.open();
    await seed(metadata);
    for (let i = 4; i < 9; i++) await createFolder(metadata, i);
    const first = await metadata.list({ kind: 'folder', scope, parentFolderId: uuid(3), limit: 2 });
    expect(first.items.map((item) => item.id)).toEqual([uuid(4), uuid(5)]);
    const second = await metadata.list({ kind: 'folder', scope, parentFolderId: uuid(3), limit: 2, cursor: first.nextCursor! });
    expect(second.items.map((item) => item.id)).toEqual([uuid(6), uuid(7)]);
    const third = await metadata.list({ kind: 'folder', scope, parentFolderId: uuid(3), limit: 2, cursor: second.nextCursor! });
    expect(third.items.map((item) => item.id)).toEqual([uuid(8)]);
    expect(third.nextCursor).toBeNull();
  });

  it('stores settings overrides with versions and refuses a stale version', async () => {
    const metadata = await fixture.open();
    await seed(metadata);
    const target = await metadata.getSettings(scope);
    await metadata.settings.execute(settingsCommand(target.id, { scope, schemaVersion: 2, requestId: requestId(),
      expectedVersion: 1, patch: { retention: { mode: 'manual' } } }));
    expect(await metadata.getSettings(scope)).toMatchObject({ version: 2, overrides: { retention: { mode: 'manual' } } });
    await expect(metadata.settings.execute(settingsCommand(target.id, { scope, schemaVersion: 2, requestId: requestId(),
      expectedVersion: 1, patch: { retention: { mode: 'manual' } } }))).rejects.toMatchObject({ code: 'conflict' });
  });
});
