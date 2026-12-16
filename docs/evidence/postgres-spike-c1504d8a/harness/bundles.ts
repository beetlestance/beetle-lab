// SPIKE-ONLY global setup: provides the counting worker as the 'metadata' bundle.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'tsup';
import type { TestProject } from 'vitest/node';

const entries = { journal: 'agent/src/journal/worker.ts', metadata: 'docs/evidence/postgres-spike-c1504d8a/harness/counting-worker.ts' } as const;
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const root = await mkdtemp(join(tmpdir(), 'beetle-spike-bundles-'));
  const bundles = {} as Record<string, string>;
  for (const [name, entry] of Object.entries(entries)) {
    const outDir = join(root, name);
    await build({ config: false, entry: { worker: entry }, outDir, format: ['esm'], platform: 'node', target: 'node24',
      bundle: true, noExternal: [/.*/], shims: true, removeNodeProtocol: false, splitting: false, silent: true });
    bundles[name] = join(outDir, 'worker.js');
  }
  project.provide('workerBundles', bundles as never);
  return async () => { await rm(root, { recursive: true, force: true }); };
}
