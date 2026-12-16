// SPIKE-ONLY worst-case shapes for the Postgres P1 spike. Run with vitest.count.config.ts and
// SPIKE_COUNT_FILE set: worker operations are counted by count-patch.ts in the worker; in-process
// retention previews are counted here with the same rule (one execution = one round trip).
import { it, expect } from 'vitest';
import { appendFileSync } from 'node:fs';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { scope, seed, storageFixture, uuid, createFolder, requestId, digest } from '../../../../app/test/storage/fixture.js';
import { append, createSuite, suiteCommand } from '../../../../app/test/storage/suites-fixture.js';
import { runCommand, runOptions, runRequest } from '../../../../app/test/storage/runs-fixture.js';
import { prepareNamespaceCommand } from '../../../../app/src/application/namespaces/index.js';
import { history, command } from '../../../../app/test/retention/selection-fixture.js';
import { parentCommand } from '../../../../app/test/retention/parent-fixture.js';
import { ParentRetentionSnapshots } from '../../../../app/src/adapters/outbound/sqlite/retention-parent/index.js';

const out = process.env.SPIKE_COUNT_FILE!;
const fixture = storageFixture();
const mark = (scenario: string) => appendFileSync(out, `${JSON.stringify({ suite: 'marker', op: `scenario:${scenario}` })}\n`);

let counting = false;
let executions = 0;
const proto = StatementSync.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
for (const method of ['run', 'get', 'all', 'iterate']) {
  const original = proto[method]!;
  proto[method] = function (this: unknown, ...args: unknown[]) { if (counting) executions++; return original.apply(this, args); };
}
const exec = (DatabaseSync.prototype as unknown as Record<string, (...a: unknown[]) => unknown>).exec!;
(DatabaseSync.prototype as unknown as Record<string, unknown>).exec = function (this: unknown, sql: unknown) { if (counting) executions++; return exec.call(this, sql); };
function measure<T>(op: string, scale: Record<string, number>, work: () => T): T {
  executions = 0; counting = true; const start = performance.now();
  try { return work(); } finally {
    counting = false;
    appendFileSync(out, `${JSON.stringify({ suite: 'in-process', op, ok: true, stmts: executions, ms: +(performance.now() - start).toFixed(3), ...scale })}\n`);
  }
}

it('subtree walk: patchFolder on a folder whose subtree holds 10,000 folders', async () => {
  const metadata = await fixture.open(); await seed(metadata);
  await createFolder(metadata, 10, uuid(3), scope, 'Top');
  // Fan-out 10 under Top: 10 + 100 + 1,000 + 8,889 descendants = 10,000 nodes with Top (height 4).
  let next = 11;
  let level = [10];
  for (let depth = 1, made = 1; depth <= 4 && made < 10000; depth++) {
    const below: number[] = [];
    for (const parent of level) for (let k = 0; k < 10 && made < 10000; k++, made++) {
      await createFolder(metadata, next, uuid(parent), scope, `F${next}`); below.push(next++);
    }
    level = below;
  }
  mark('subtree-10000');
  const folder = await metadata.namespaces.execute(prepareNamespaceCommand({ kind: 'patchFolder', id: uuid(10),
    request: { requestId: requestId(), scope, expectedVersion: 1, name: 'Top renamed' } } as never, digest));
  expect(folder).toMatchObject({ name: 'Top renamed' });
});

it('history search: 256 matched folders, 255 suites, 255 runs with matching notes, counts on', async () => {
  const metadata = await fixture.open(undefined, runOptions(256)); await seed(metadata);
  await metadata.updateRuntime(null); // capacity unknown: runs queue durably without a storage charge
  await createFolder(metadata, 10, uuid(3), scope, 'Needle root');
  let runs = 0;
  for (let i = 0; i < 255; i++) {
    const folder = await createFolder(metadata, 100 + i, uuid(10), scope, `Child ${i}`);
    const suite = await createSuite(metadata, 2000 + i, scope, `S ${i}`);
    const moved = await metadata.suites.execute(suiteCommand({ kind: 'patchSuite', id: suite.id,
      request: { scope, requestId: requestId(), expectedVersion: suite.version, folderId: folder.id } })) as { version: number; id: string };
    const revision = await append(metadata, { ...suite, version: moved.version } as never, 3000 + i);
    // The fixture's run quota stops admission after about 150 queued runs; keep the folders and suites.
    if (runs < 0) continue;
    try { await metadata.runs.execute(runCommand(revision.id, 100000 + i * 1000, { ...runRequest(revision.id), note: `needle note ${i}` } as never)); runs++; }
    catch (error) { if ((error as { code?: string }).code !== 'capacity_unavailable') throw error; appendFileSync(out, `${JSON.stringify({ suite: 'marker', op: 'runs-admitted', runs })}\n`); runs = -1; }
  }
  for (let step = 0; ; step++) {
    try { await metadata.runs.listRuns({ scope, limit: 1, name: 'needle' }); break; }
    catch (error) { if ((error as { code?: string }).code !== 'search_indexing' || step > 200) throw error; }
  }
  mark('history-search-worst');
  const page = await metadata.runs.listRuns({ scope, limit: 100, name: 'needle', includeCounts: true } as never);
  expect(page.items.length).toBeGreaterThan(0);
  mark('history-search-plain');
  await metadata.runs.listRuns({ scope, limit: 100, name: 'needle' });
});

it('retention previews over a full 100-run window (in-process store)', () => {
  const f = history(101);
  try {
    const page = measure('previewWorkspaceRetention', { runs: 101, limit: 100 }, () => f.retention.preview(command(f, 0, 100)));
    expect(page.scanned).toBe(100);
    const parent = new ParentRetentionSnapshots(f.db, f.reads);
    const base = parentCommand(f, 7, undefined, { kind: 'installation' });
    const input = { ...base, request: { ...base.request, page: { limit: 100 } } };
    measure('previewParentRetention', { runs: 101, limit: input.request.page.limit }, () => parent.preview(input as never));
  } finally { f.db.close(); }
});
