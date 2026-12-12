# Slow-storage harness at acfd88df

The experiment files behind [slow storage at acfd88df](../slow-storage-acfd88df.md), kept
as they were run. They are drafts outside the test tree, so CI never picks them up, and
they skip without the injector. CI's own slow-storage lane is `tools/slow-storage/`.

| File                                       | Purpose                                                                           |
| ------------------------------------------ | --------------------------------------------------------------------------------- |
| `slowfs.c`                                 | macOS fsync injector; build with `clang -dynamiclib -O2 -o slowfs.dylib slowfs.c` |
| `journal-slow-storage.experiment.test.ts`  | Copy to `agent/test/journal/`                                                     |
| `metadata-slow-storage.experiment.test.ts` | Copy to `app/test/storage/`                                                       |
| `capture.experiment.test.ts`               | Copy to `agent/test/journal/`; needs `CAPTURE_DIR`                                |
| `replay.mjs`, `bench.js`                   | Container replay and raw latency probe                                            |
| `results/`                                 | Raw JSONL                                                                         |

To run an experiment:

```sh
SLOWFS_MATCH=beetle-events- SLOWFS_MS=0 SLOWFS_LOG=/abs/j.log SLOWFS_OUT=/abs/out.jsonl \
  DYLD_INSERT_LIBRARIES=/abs/slowfs.dylib node node_modules/vitest/vitest.mjs run <file>
```

Run vitest through `node`, not `npx`: SIP strips `DYLD_*` when a process starts through
`/usr/bin/env`. The test files match the code at `acfd88df`; later code may need changes.
