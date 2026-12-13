import { afterEach, expect, it } from 'vitest';
import { chmod, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { StoreMoveRequiredError, artefactMove, moveBound, readArtefactMove, readMoveBound, readMovedOutputs } from '../../src/bootstrap/output-runtime/move-fact.js';
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function root() { const path = await realpath(await mkdtemp(join(tmpdir(), 'beetle-move-fact-'))); roots.push(path); return path; }
const fact = { version: 1, operationId: '00000000-0000-4000-8000-0000000000aa', movedAt: '2026-11-27T06:23:11.202Z' };
it('reads the projected move bound in nanoseconds, and nothing for a home that never moved', async () => {
  const data = await root(); expect(await readMoveBound(data)).toBeUndefined();
  await writeFile(join(data, 'move.json'), JSON.stringify(fact), { mode: 0o600 });
  expect(await readMoveBound(data)).toBe(1795760591202n * 1_000_000n);
});
it.each([
  { ...fact, version: 2 }, { ...fact, operationId: 'x' }, { ...fact, movedAt: '2026-11-27' },
  { ...fact, movedAt: '2026-02-30T00:00:00.000Z' }, { ...fact, extra: true }, null, [],
])('refuses a malformed fact %#', (value) => { expect(() => moveBound(value)).toThrow('Invalid move fact'); });
it('refuses a fact that is not a private regular file', async () => {
  const data = await root(); await writeFile(join(data, 'move.json'), JSON.stringify(fact), { mode: 0o644 });
  await expect(readMoveBound(data)).rejects.toThrow('Invalid move fact');
  await chmod(join(data, 'move.json'), 0o600); await writeFile(join(data, 'other.json'), JSON.stringify(fact), { mode: 0o600 });
  await rm(join(data, 'move.json')); await symlink(join(data, 'other.json'), join(data, 'move.json'));
  await expect(readMoveBound(data)).rejects.toThrow('Invalid move fact');
});
// Decision 049: the artefact move's fact, and how both facts bound a start.
const artefacts = { version: 1, operationId: '00000000-0000-4000-8000-0000000000bb', state: 'switched', to: 's3', movedAt: '2026-12-13T10:00:00.000Z' };
it('reads the artefact move fact and refuses one still copying', async () => {
  const data = await root(); expect(await readArtefactMove(data)).toBeUndefined();
  expect(await readMovedOutputs(data)).toEqual({});
  await writeFile(join(data, 'artefact-move.json'), JSON.stringify({ ...artefacts, state: 'copying', movedAt: null }), { mode: 0o600 });
  expect(await readArtefactMove(data)).toEqual({ operationId: artefacts.operationId, state: 'copying', to: 's3', movedAtMs: null });
  await expect(readMovedOutputs(data)).rejects.toBeInstanceOf(StoreMoveRequiredError);
  await expect(readMovedOutputs(data)).rejects.toMatchObject({ code: 'store_move_required' });
});
it('bounds moved files by the later of both facts and names a switched move into S3', async () => {
  const data = await root(); const switched = Date.parse(artefacts.movedAt);
  await writeFile(join(data, 'artefact-move.json'), JSON.stringify(artefacts), { mode: 0o600 });
  expect(await readMovedOutputs(data)).toEqual({ movedAtNs: BigInt(switched) * 1_000_000n, s3: { operationId: artefacts.operationId, movedAtMs: switched } });
  await writeFile(join(data, 'move.json'), JSON.stringify(fact), { mode: 0o600 });
  expect((await readMovedOutputs(data)).movedAtNs).toBe(BigInt(switched) * 1_000_000n);
  await writeFile(join(data, 'artefact-move.json'), JSON.stringify({ ...artefacts, to: 'local', movedAt: '2026-11-01T00:00:00.000Z' }));
  expect(await readMovedOutputs(data)).toEqual({ movedAtNs: 1795760591202n * 1_000_000n });
});
it.each([
  { ...artefacts, version: 2 }, { ...artefacts, state: 'moved' }, { ...artefacts, to: 'external' }, { ...artefacts, movedAt: null },
  { ...artefacts, state: 'copying' }, { ...artefacts, operationId: 'x' }, { ...artefacts, extra: 1 }, null,
])('refuses a malformed artefact move fact %#', (value) => { expect(() => artefactMove(value)).toThrow('Invalid move fact'); });
