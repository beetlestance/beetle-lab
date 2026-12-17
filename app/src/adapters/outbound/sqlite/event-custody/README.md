# Event custody

Public entrypoint: `index.ts` exposes the synchronous EventCustody worker owner and
private RPC capture functions. Metadata.events implements the asynchronous port.
Inputs/replies bind the original retained execution, generation and journal UUID.

Ingest captures the original batch independently of its fixed carrier, validates
with domain/events, and preflights canonical overlap and the immutable allocation.
One immediate transaction appends only a contiguous suffix; schema 007 triggers
advance the counters. Compact successful replies are serialized before COMMIT.
Expected quota/replay blockage persists first evidence without partial event rows.
Unknown SQL/serialization failures propagate as unavailable; no ACK is sent here.
Finalization alone clears event_pending, so load and ingest of an exact finalized
binding read its final cursor (ingest accepts only an empty batch at the final seq) instead
of refusing it: delivery may have discovered the original before finalization committed.
A problem (`missing_receipt`, `cursor_expired`, …) recorded for an exact finalized binding returns
that cursor and writes nothing: the log is complete, and the agent may forget or prune the attempt
once its copy is released.

Closure (`closure.ts`, decision 055): `close` records one immutable `event_closures` row for a
blocked cursor once the adopted source or absence proof fixes the final sequence, and logs a
fixed `event_log_closed` line for fault reasons; `confirmClosure` stores the discard-ACK
receipt. `finalizedState` accepts a closed binding over its stored prefix.

Scan uses the pending-obligation index, limit+1 rows and installation/lane-bound
keyset cursors with a captured upper position. Event rows are never pruned here.
There is no network, Run projection, lifecycle finalization or output settlement.
Metadata close fences new originals and drains issued commands in worker FIFO.

Bounds: batch100/262144 bytes, record66048 bytes, control/state4096 bytes,
page 65536 bytes, scan32, cursor1024 bytes. Retained rows<=65536 and retained
control bytes<=min(original payload allowance,64 MiB), without another usage charge.

Scoped check: `vitest run app/test/storage/events --maxWorkers=1`.
