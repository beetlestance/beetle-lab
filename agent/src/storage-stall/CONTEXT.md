# Storage stall monitor

Public entrypoint: `index.ts`, the process `storageStalls` monitor (decision 042).
Staging (`Boundary.io`) and collection reads (`io` of control and output collection) register
each issued native file operation with their own no-progress bound; time queued for a paced
thread (`io-pacing/`) does not count. One still unanswered past
it is a stall: `/healthz` (`transport/storage-health.ts`) answers 503 with
`stall: storage_stalled` until the operation returns. It logs `storage_stalled` once per stall
and `storage_stall_cleared` with a fixed `owner` and `forMs`, never a path.
It never cancels, releases, retries or exits; owners keep their originals and outcomes.
While it reports a stall, `installation/enqueue.ts` defers each new original offer before
preflight or a Journal write (429 `budget_unavailable`, retry `transport`); accepted originals
replay. The backend keeps the run queued; the capabilities frame is unchanged (decision 042).
The Journal has its own watchdog and is not tracked here.
Contract: `docs/system/contracts/storage.md`. Tests: `agent/test/*/stall.test.ts`.
