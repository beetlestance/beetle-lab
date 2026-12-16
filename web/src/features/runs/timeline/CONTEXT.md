# Execution activity

Public entry: ExecutionActivity({run, terminal}), composed by RunDetail and keyed
by requested scope/run/active attempt. Uses the generated client and registered
runEvents query key. readTimeline owns at most two bootstrap reads, then one
resume read per operation. Abort signals and a retired owner fence both calls.
The single query stores projected display data only; at most 100 rows / 64 KiB
UTF-8 serialized rows, with explicit omission. No raw event corpus is cached.
Each row keeps its event kind; live sealing and result milestones reuse it.
Narrative mode separates saved stage offsets from recorded source clocks.
Raw facts are in details, with no second event reader.
Progress uses phase transitions/increasing useful units; resources are reported
container aggregates in one compact row. The latest sampled memory peak and the runtime.exited
record feed engine-stop evidence; cpu-load.ts folds execute CPU into rate buckets. Application Run/result remain the verdict authority.
A Run first seen live follows the run event stream (stream.ts, useEventStream.ts):
one EventSource per attempt, shared by every reader, opened from the bootstrap cursor,
closed while unfocused. Frames are checked against the attempt and folded through
project; a skipped seq is read back. Polling (two seconds, pauses hidden, stops on
errors) runs only while the stream connects or after it ends, is refused or fails.
Terminal transition waits the issued read then refreshes once and drains backlog.
Retirement cancels/removes the exact query; generated client validates scope and
cursor and this owner verifies active attempt. SessionApp remounts on generation.
Focused checks: node ../../../node_modules/vitest/vitest.mjs run
web/src/features/runs/timeline --maxWorkers=1 (from assigned worktree).
