# Paced file operations

Public entrypoint: `index.ts`, the process `ioPacer` (decision 063, amended 17 December 2026).
Staging (`Boundary.io` in `staging/bounds.ts`) and collection reads (`io` of output, live-history
and control collection: `collection/output/lifetime.ts`, `collection/control/operation.ts`) issue
each native file operation through it, so together they hold at most `PACED_IO_TASKS` (2) of
libuv's four threads. The output guard's scans (`ScanBoundary`) and every close are not paced:
scans keep the other two threads and wait behind at most two staging or collection operations
instead of every queued copy and read, and a close never waits behind queued work. The no-task
receipt's Docker requests run through the same collection `io` and so are paced too.

Waiters are served first in, first out. A permit covers one issued operation and returns when it
settles or when its owner stops (cancelled, expired, closed), whichever is first: a stalled
original stays the owner's, but no longer holds other owners back. Nothing paced takes a second
permit, so it cannot deadlock. The owner's check runs when the permit is granted, and an owner
that stops while queued leaves the queue at once: it issues nothing. Time spent queued is not a
storage stall; the stall monitor starts when the operation is issued.

Evidence: `docs/evidence/guard-pacing-921eedb0/`. Tests: `agent/test/io-pacing/`.
