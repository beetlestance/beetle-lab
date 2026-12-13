# History indexing lifetime

startRunHistoryIndexer owns one HistoryTurn, no detached queue. Each turn's 45 s
monotonic bound (`stallMs`) counts time since its last progress and covers
metadata/native/projection/commit. Expiry immediately fences/aborts and reports problem
`deadline` while held originals still occupy admission; once they settle indexing resumes
(decision 042). Expiry is not a failure; close still waits for settlement.
All phases check the same owner after awaits and before another effect. Existing
commits can have unknown outcomes; restart/CAS replay never causes execution.
One indexed due key per turn; pending publication and an unreachable external store
(`store_unavailable`, decision 044) defer 30 s, busy defers 1 s. Known
metric read failures persist unavailable; unexpected storage/lifetime failures
stop the indexer with observable state. No target/engine/cleanup effects.
Private metadata originals retain failed worker termination. Shared metadata,
metric service and namespace remain bootstrap-owned. Bootstrap must drain this
indexer before closing those owners. Contract: docs/system/contracts/public-api.md#run-history.
Focused tests: app/test/run-history-index; fake clocks test held originals.
