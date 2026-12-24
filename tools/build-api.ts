import { build } from 'tsup';
import type { Plugin } from 'esbuild';

/** Decision 045: the OpenTelemetry SDK stays in otel-export.js, loaded only when export is selected. */
const separateTelemetry: Plugin = {
  name: 'separate-otel-export',
  setup(builder) {
    builder.onResolve({ filter: /^\.\/otel-export\.js$/ }, (args) =>
      args.importer.endsWith('bootstrap/main.ts') ? { path: './otel-export.js', external: true } : undefined,
    );
  },
};

await build({
  entry: {
    health: 'app/src/bootstrap/health-check.ts',
    main: 'app/src/bootstrap/main.ts',
    worker: 'app/src/adapters/outbound/sqlite/worker.ts',
    // Plan P5: the Postgres helper thread the metadata worker starts; the only module with `pg`.
    'postgres-helper': 'app/src/adapters/outbound/postgres/helper.ts',
    'otel-export': 'app/src/bootstrap/otel-export.ts',
    // Decision 065: the chart worker container runs the backend image with this entrypoint, and
    // starts the child once per job.
    'chart-worker': 'app/src/bootstrap/chart-worker/main.ts',
    'chart-job': 'app/src/bootstrap/chart-worker/job.ts',
    'profile-job': 'app/src/bootstrap/chart-worker/profile-job.ts',
    'endpoint-job': 'app/src/bootstrap/chart-worker/endpoint-job.ts',
  },
  outDir: 'app/dist',
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  bundle: true,
  noExternal: [/.*/],
  // pg's optional native binding is never installed or loaded.
  external: ['pg-native'],
  shims: true,
  removeNodeProtocol: false,
  splitting: false,
  clean: false,
  esbuildPlugins: [separateTelemetry],
  banner: {
    js: "import { createRequire as createNodeRequire } from 'node:module'; const require = createNodeRequire(import.meta.url);",
  },
});
