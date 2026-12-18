export function sourceCases(kind: string) {
  if (kind === 'repeated-memory')
    return [{ id: 'repeated-memory', script: 'bounded-load/run.ts', args: [] as string[], timeoutMs: 600000 }];
  // Plan P7, report only in release.yml: the same trials with the backend's metadata in PostgreSQL.
  if (kind === 'repeated-memory-postgres')
    return [
      {
        id: 'repeated-memory-postgres',
        script: 'bounded-load/run.ts',
        args: ['default', 'postgres'],
        timeoutMs: 600000,
      },
    ];
  // Decision 069, report only in release.yml: three runs on a one-run output pool.
  if (kind === 'copy-release')
    return [{ id: 'copy-release-pool', script: 'copy-release/pool-run.ts', args: [] as string[], timeoutMs: 900000 }];
  if (kind === 'rss') return [{ id: 'control-rss', script: 'rss/run.ts', args: [] as string[], timeoutMs: 600000 }];
  if (kind === 'long-stream')
    return [{ id: 'long-stream', script: 'soak/run.ts', args: [] as string[], timeoutMs: 2160000 }];
  if (kind !== 'conformance') throw Error('Unknown native source profile');
  return [
    ...['executors', 'thresholds', 'failures'].map((profile) => ({
      id: 'engine-' + profile,
      script: 'parity/run.ts',
      args: ['default', profile],
      timeoutMs: 600000,
    })),
    { id: 'requests-data', script: 'requests/run.ts', args: [] as string[], timeoutMs: 600000 },
    ...['shared', 'isolated'].map((profile) => ({
      id: 'parallel-' + profile,
      script: 'parallel/run.ts',
      args: ['default', profile],
      timeoutMs: 600000,
    })),
    // A preferIdle run on a host kept busy by a bounded burner container (idle/CONTEXT.md).
    { id: 'idle-busy-host', script: 'idle/run.ts', args: [] as string[], timeoutMs: 600000 },
  ];
}
