import { build } from 'tsup';

await build({
  entry: {
    main: 'tools/install/cli.ts',
    recovery: 'tools/recovery/cli.ts',
    history: 'tools/recovery/history-container.ts',
    'recovery-container': 'tools/recovery/container.ts',
    starter: 'tools/install/starter-cli.ts',
    local: 'tools/install/local-cli.ts',
    compose: 'tools/install/compose/index.ts',
    'remote-agent': 'tools/install/remote/index.ts',
    capacity: 'tools/install/capacity-cli.ts',
    'compose-capacity': 'tools/install/compose-capacity.ts',
    'agent-worker': 'agent/src/journal/worker.ts',
    'backend-worker': 'app/src/adapters/outbound/sqlite/worker.ts',
    // Plan P6: setup reaches a PostgreSQL metadata store through the backend's helper thread.
    'postgres-helper': 'app/src/adapters/outbound/postgres/helper.ts',
  },
  outDir: 'tools/install/dist',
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
  banner: {
    js: "import { createRequire as createNodeRequire } from 'node:module'; const require = createNodeRequire(import.meta.url);",
  },
});
