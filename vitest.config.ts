import { defineConfig } from 'vitest/config';
// Three files run at once; ci/tests keeps their scratch in a tmpfs. ci/slow-storage runs its
// real-disk files one at a time (tools/slow-storage). Web tests wait up to 5 s for an element.
export default defineConfig({
  test: {
    include: ['{app,agent,contracts,web,tools,engines/k6}/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    // Worker bundles are built once per run, not in each file (tools/fixtures/worker-bundles.ts).
    globalSetup: ['tools/fixtures/worker-bundles.ts'],
    maxWorkers: 3,
    setupFiles: ['tools/fixtures/dom-wait.ts'],
    testTimeout: 10000,
    hookTimeout: 10000,
  },
});
