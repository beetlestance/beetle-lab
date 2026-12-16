# Retired namespace reclamation

Entry: OutputDeletions `reclaimRetiredOutputs` (Metadata.outputDeletions.reclaimRetired).
Decisions 034 and 056; contract docs/system/contracts/namespaces.md.

Runs inside the caller's immediate transaction. It reads at most `limit` (<=32) rows:
workspaces by `workspaces_page` keyset, then (inputs.ts) published, then failed inputs of
one retired workspace by `inputs_recovery`, then Run headers by `runs_page`. An input moves
to `deleting` with a request ID derived from it; input maintenance removes the bytes.
Run eligibility is a set of indexed probes: terminal, no intent, no pin (retirement
already released them), exactly one attempt, no export job. Notes do not block. It also needs positive custody facts and a
funded cleanup control. Eligible Runs get an ordinary Begin with deterministic deletion
and request IDs derived from the Run ID, so a replay begins nothing new.

Never deletes rows or files and never charges or refunds. Live workspaces are skipped. The cursor is a validated position hint only; Run reads re-check `retired=1`.
Tests: app/test/retired-reclaim/*.test.ts, app/test/output-deletion-runtime/reclaim.test.ts.
