import { afterEach, expect, it } from 'vitest';
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { coldBackup } from '../src/backup.js';
import { sourceLayout } from '../src/layout.js';

// Decision 044: a cold backup of an installation bound to an external store refuses
// `external_store` before any lease, destination or copy; a restore can never meet one, because
// no archive of such an installation is made.
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const workers = {
  agentWorkerUrl: new URL('file:///nonexistent/agent-worker.js'),
  metadataWorkerUrl: new URL('file:///nonexistent/backend-worker.js'),
};
const installationId = '00000000-0000-4000-8000-0000000000e1';
const binding = {
  artefacts: { kind: 's3', bucket: 'beetle', endpoint: 'http://127.0.0.1:7070', region: null, prefix: 'lab', forcePathStyle: true, installationId },
};
async function source(selector: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'beetle-backup-store-')));
  roots.push(root);
  const data = join(root, 'data');
  await mkdir(join(data, 'config'), { recursive: true, mode: 0o700 });
  await mkdir(join(data, 'backend'), { mode: 0o700 });
  await writeFile(join(data, 'config/configuration-state.json'), selector, { mode: 0o600 });
  await mkdir(join(root, 'maintenance'), { mode: 0o700 });
  return { data, destination: join(root, 'maintenance/backup-001') };
}
async function backup(selector: string): Promise<string> {
  const s = await source(selector);
  const operation = { signal: new AbortController().signal, deadline: performance.now() + 10_000 };
  const limits = { maximumBytes: 8_388_608, maximumEntries: 100 };
  try {
    await coldBackup({ layout: sourceLayout(s.data), destination: s.destination, limits, operation }, workers);
    return 'resolved';
  } catch (error) {
    await expect(lstat(s.destination)).rejects.toMatchObject({ code: 'ENOENT' });
    return error instanceof Error && 'code' in error ? String(error.code) : 'unknown';
  }
}

it('refuses an installation bound to an S3 store with external_store and creates nothing', async () => {
  expect(await backup(JSON.stringify({ version: 2, installationId, stores: binding }))).toBe('external_store');
});

it('refuses on the recorded field alone, before the configuration loader judges it', async () => {
  expect(await backup(JSON.stringify({ version: 2, stores: null }))).toBe('external_store');
});

it('lets a local installation through to the cold source checks', async () => {
  // No agent configuration in this synthetic root, so the next step fails, but not on the store.
  const code = await backup(JSON.stringify({ version: 2, installationId }));
  expect(code).not.toBe('external_store');
  expect(code).not.toBe('resolved');
});

it('refuses an unreadable selector as integrity', async () => {
  expect(await backup('{"version":2,')).toBe('integrity');
});
