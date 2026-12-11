import { defineConfig } from 'vitest/config';
// Functional files share real disk I/O. Explicit races still overlap within each test.
export default defineConfig({
  test: {
    include: ['{app,agent,contracts,web,tools,engines/k6}/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    // Worker bundles are built once per run, not in each file (tools/fixtures/worker-bundles.ts).
    globalSetup: ['tools/fixtures/worker-bundles.ts'],
    maxWorkers: 1,
    testTimeout: 10000,
    hookTimeout: 10000,
  },
});
