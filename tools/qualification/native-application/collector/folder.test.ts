import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { exportFileName, prepareCollectorFolder } from './collector.js';
import { failureCode } from './evidence.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'collector-folder-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const mode = async (path: string) => (await stat(path)).mode & 0o777;
async function refusal(work: Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await work;
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error('Expected the folder to be refused');
}

it('creates the collector folder run.ts names but never creates (3.0.0 failed with ENOENT)', async () => {
  const directory = join(root, 'collector');
  const { out, file } = await prepareCollectorFolder(directory);
  expect(await mode(directory)).toBe(0o700);
  expect(await mode(out)).toBe(0o777);
  expect(await mode(file)).toBe(0o644);
  expect(await readFile(file, 'utf8')).toContain(`path: /out/${exportFileName}`);
});
it('refuses an existing folder rather than reusing it, and codes the error without its path', async () => {
  const directory = join(root, 'collector');
  await mkdir(directory);
  const error = await refusal(prepareCollectorFolder(directory));
  expect(error).toMatchObject({ code: 'EEXIST' });
  expect(failureCode(error.message)).toBe('filesystem');
  const missing = await refusal(prepareCollectorFolder(join(root, 'absent', 'collector')));
  expect(missing).toMatchObject({ code: 'ENOENT' });
  expect(failureCode(missing.message)).toBe('filesystem');
  expect(failureCode('Collector readiness deadline')).toBe('collector');
});
