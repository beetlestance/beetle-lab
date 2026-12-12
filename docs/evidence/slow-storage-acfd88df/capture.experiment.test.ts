// EXPERIMENT ONLY: records real worker bundles, workerData and commands for replay in a throttled container.
import { it } from 'vitest';
import { writeFile, copyFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openJournal } from '../../src/journal/index.js';
import { journalFixture } from './fixtures.js';
import { storageFixture, seed } from '../../../app/test/storage/fixture.js';
const OUT = process.env.CAPTURE_DIR;
const jf = journalFixture(); const mf = storageFixture();
function wrapper(bundle: URL, name: string) {
  return `import {parentPort, workerData} from 'node:worker_threads'; import {appendFileSync, writeFileSync} from 'node:fs';
  writeFileSync(${JSON.stringify(join(OUT ?? '/tmp', name + '-workerData.json'))}, JSON.stringify(workerData));
  const on = parentPort.on.bind(parentPort);
  parentPort.on = (e, l) => on(e, e === 'message' ? c => { appendFileSync(${JSON.stringify(join(OUT ?? '/tmp', name + '-commands.jsonl'))}, JSON.stringify(c) + '\\n'); l(c); } : l);
  await import(${JSON.stringify(bundle.href)});`;
}
it.runIf(Boolean(OUT))('capture', async () => {
  await mkdir(OUT!, { recursive: true });
  const jb = jf.workerUrl(); await copyFile(fileURLToPath(jb), join(OUT!, 'journal-worker.js'));
  const je = join(dirname(fileURLToPath(jb)), 'cap.mjs'); await writeFile(je, wrapper(jb, 'journal'));
  const j = await openJournal({ path: jf.path(), workerUrl: pathToFileURL(je) });
  const offers = Array.from({ length: 31 }, (_, i) => ({ ...jf.offer(), attemptId: `00000000-0000-4000-8001-${String(i + 1).padStart(12, '0')}` }));
  for (const o of offers) await j.immutableOffer(o);
  for (const o of offers) await j.durableCancel({ attemptId: o.attemptId, organizationId: o.organizationId, workspaceId: o.workspaceId });
  await j.close();
  const mb = mf.workerUrl(); await copyFile(fileURLToPath(mb), join(OUT!, 'metadata-worker.js'));
  const me = join(dirname(fileURLToPath(mb)), 'cap.mjs'); await writeFile(me, wrapper(mb, 'metadata'));
  const m = await mf.open(mf.path(), { workerUrl: pathToFileURL(me) }); await seed(m); await mf.close(m);
}, 60000);
