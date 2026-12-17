import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type * as FsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';

const replace = { path: '' };
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof FsPromises>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      if (args[0] === replace.path) {
        replace.path = '';
        await actual.unlink(args[0]);
      }
      return handle;
    },
  };
});
const { readDeliveryJson } = await import('./files.js');
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
it('fails closed with a retryable code when the leaf is replaced between open and stat', async () => {
  const root = await mkdtemp(join(tmpdir(), 'beetle-delivery-replaced-'));
  roots.push(root);
  const file = join(root, 'marker.json');
  await writeFile(file, '{}', { mode: 0o600 });
  replace.path = file;
  await expect(readDeliveryJson(file)).rejects.toMatchObject({
    code: 'EREPLACED',
    message: expect.stringContaining('metadata bound'),
  });
});
