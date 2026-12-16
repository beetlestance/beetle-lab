# Output deletion metadata

Public entry: OutputDeletions through Store and Metadata.outputDeletions.
Owner contract: docs/system/contracts/outputs-settlement.md; private port
app/src/ports/output-deletion-metadata.ts. Migration 013 owns additive guards.

Begin participates in the shared receipt-first Store transaction. Other operations
own one immediate transaction. Capture bounded requests before replay, and bind
replies at worker and caller seams. Discovery<=32, files<=128, each record<=8 KiB.
No native IO, remote calls, public route or scheduler lives here. reclaimRetiredOutputs
delegates to ../retired-reclaim, which calls Begin inside the same transaction.

Facts require immutable finalization and released execution/closed events, or
positive single-attempt unsent-cancellation witnesses. Legacy absence is unknown.
Persist actual native preparation before unlink; reconstruct exact original file
records from retained source/slot owners. First namespace is immutable. File
progress1->2->3 and intent progress are separate from deletion generation 1.
Matching replay does not advance counts. Committed intent fences new artifact reads.
fact-rows.ts gives captureFacts its per-attempt rows: one attempt at a time, or a whole
retention window up front (batchedFactRows plus ../attempt-reads.ts for the custody,
proof and charge reads), with identical answers per attempt.

ALL old rows and charges remain. Files_absent only witnesses backend published
files; producer retirement, purge and refunds require separate reviewed authority.
Tests: app/test/output-deletion/{store,guards,boundary,migration,native-worker}.test.ts.

ACK owner acks.ts reuses exact C4d request derivation; cleanup-ack-guard performs one
fixed synchronous permit-bound INSERT. Canonicalbody<=4096+512row in policy 1 ACKbucket.
Read/replay immutable; pending/unsent refuse; no driver/refund/nativeproof implied.
