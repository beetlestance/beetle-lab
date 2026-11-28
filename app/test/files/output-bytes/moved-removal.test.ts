import { afterEach, expect, it } from 'vitest';
import { copyFile, lstat, readFile, rename, unlink, writeFile, chmod } from 'node:fs/promises';
import { openStore } from '../../../src/adapters/outbound/files/outputs/store.js';
import { advance, context, finish, fixture, id, populated } from './fixture.js';
import type { Fixture } from './fixture.js';
let files: Fixture | undefined; let moved: Awaited<ReturnType<typeof openStore>> | undefined;
afterEach(async () => { await moved?.close(); moved = undefined; await files?.dispose(); files = undefined; });
/** Decision 038: the data move copies each file to a new inode under a new root. */
async function copiedByMove(bytes = 'abc') {
  files = await fixture(); const value = await populated(files);
  const publishing = { ...value, artifact: { ...value.artifact, phase: 'publishing' as const } };
  const record = advance(publishing, await finish(files.store.publish(publishing, context())), 'published');
  const path = files.path(record, true);
  await rename(path, path + '.old'); await copyFile(path + '.old', path); await unlink(path + '.old');
  if (bytes !== 'abc') await writeFile(path, bytes); await chmod(path, 0o600);
  await files.store.close();
  return { record, path, ctimeNs: (await lstat(path, { bigint: true })).ctimeNs };
}
async function open(movedAtNs?: bigint) {
  const options = { ...files!.options, createLease: false };
  moved = await openStore(movedAtNs === undefined ? options : { ...options, movedAtNs });
  return moved;
}
const intent = (record: Awaited<ReturnType<typeof copiedByMove>>['record']) => ({ record, deletionId: id(40), deletionVersion: 1 });
it('removes a published file the settled move copied, after the durable proof', async () => {
  const { record, path, ctimeNs } = await copiedByMove(); const store = await open(ctimeNs + 1_000_000n);
  const plan = await finish(store.prepareRemoval(intent(record), context()));
  expect((await finish(store.remove(plan, context()))).phase).toBe('absent');
  await expect(lstat(path)).rejects.toMatchObject({ code: 'ENOENT' });
});
it('keeps the strict identity rule without a move fact', async () => {
  const { record, path } = await copiedByMove(); const store = await open();
  await expect(finish(store.prepareRemoval(intent(record), context()))).rejects.toMatchObject({ code: 'integrity' });
  expect(await readFile(path, 'utf8')).toBe('abc');
});
it('refuses a file whose status changed after the move settled', async () => {
  const { record, path, ctimeNs } = await copiedByMove(); const store = await open(ctimeNs - 1n);
  await expect(finish(store.prepareRemoval(intent(record), context()))).rejects.toMatchObject({ code: 'integrity' });
  expect(await readFile(path, 'utf8')).toBe('abc');
});
it('refuses a copied file whose bytes differ from the sealed digest', async () => {
  const { record, path, ctimeNs } = await copiedByMove('xyz'); const store = await open(ctimeNs + 1_000_000n);
  await expect(finish(store.prepareRemoval(intent(record), context()))).rejects.toMatchObject({ code: 'integrity' });
  expect(await readFile(path, 'utf8')).toBe('xyz');
});
it('refuses a malformed move bound', async () => {
  files = await fixture(); await files.store.close();
  await expect(openStore({ ...files.options, createLease: false, movedAtNs: 5 as unknown as bigint })).rejects.toMatchObject({ code: 'invalid_input' });
  await open();
});
