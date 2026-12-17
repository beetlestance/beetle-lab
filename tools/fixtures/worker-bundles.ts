import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'tsup';
import { inject } from 'vitest';
import type { TestProject } from 'vitest/node';
import type { Worker } from 'node:worker_threads';

const entries = {
  journal: 'agent/src/journal/worker.ts',
  metadata: 'app/src/adapters/outbound/sqlite/worker.ts',
  // Plan P5: the Postgres helper thread, bundled beside the metadata worker as in app/dist.
  postgresHelper: 'app/src/adapters/outbound/postgres/helper.ts',
} as const;
const outputs: Record<WorkerBundle, string> = { journal: 'worker', metadata: 'worker', postgresHelper: 'postgres-helper' };
export type WorkerBundle = keyof typeof entries;
declare module 'vitest' {
  interface ProvidedContext {
    workerBundles: Record<WorkerBundle, string>;
  }
}

/**
 * Global setup: bundle each worker once per test run, from the current source, into a run-owned
 * directory removed at teardown. Rebuilding in every file's beforeAll cost a build per file.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const root = await mkdtemp(join(tmpdir(), 'beetle-worker-bundles-'));
  const bundles = {} as Record<WorkerBundle, string>;
  for (const [name, entry] of Object.entries(entries) as [WorkerBundle, string][]) {
    const outDir = join(root, name);
    await build({ config: false, entry: { [outputs[name]]: entry }, outDir, format: ['esm'], platform: 'node', target: 'node24',
      bundle: true, noExternal: [/.*/], external: ['pg-native'], shims: true, removeNodeProtocol: false, splitting: false, silent: true,
      banner: { js: "import { createRequire as createNodeRequire } from 'node:module'; const require = createNodeRequire(import.meta.url);" } });
    bundles[name] = join(outDir, `${outputs[name]}.js`);
  }
  project.provide('workerBundles', bundles);
  return async () => { await rm(root, { recursive: true, force: true }); };
}

/** Copy this run's bundle into a file-owned directory, so tests may still write wrappers beside it. */
export async function workerBundle(name: WorkerBundle, outDir: string): Promise<URL> {
  const source = inject('workerBundles')?.[name];
  if (!source) throw new Error(`Worker bundle ${name} was not built by the global setup`);
  await mkdir(outDir, { recursive: true });
  const target = join(outDir, `${outputs[name]}.js`);
  await copyFile(source, target);
  return pathToFileURL(target);
}

/** First worker reply after the open and migration progress messages (decision 041). */
export async function startupReply(worker: Worker): Promise<unknown> {
  for (;;) {
    const [message] = (await once(worker, 'message')) as [unknown];
    if ((message as { kind?: unknown } | null)?.kind !== 'progress') return message;
  }
}
