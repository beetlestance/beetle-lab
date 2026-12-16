// SPIKE-ONLY: runs existing tests (or *.spike.ts harnesses) with the counting metadata worker.
// From the repository root:
// SPIKE_COUNT_FILE=/abs/out.jsonl npx vitest run -c docs/evidence/postgres-spike-c1504d8a/harness/vitest.count.config.ts <filter>
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    root: fileURLToPath(new URL('../../../../', import.meta.url)),
    include: ['app/test/**/*.test.ts', 'docs/evidence/postgres-spike-c1504d8a/harness/*.spike.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    globalSetup: ['docs/evidence/postgres-spike-c1504d8a/harness/bundles.ts'],
    maxWorkers: 3,
    testTimeout: 900000,
    hookTimeout: 60000,
  },
});
