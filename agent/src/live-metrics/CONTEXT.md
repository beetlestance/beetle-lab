# Advisory live mailbox reader
The image is read from the agent's engine-report hub, not from a mounted volume (decision 074); the envelope is unchanged.
Public LiveMetricReader; construction requires a trusted compile/launch approval
(scope, producer UUID, exact subset). Never learn approval from a received frame.
The read port resolves only after actual request/response close. Reader retains
one original through cancel/close; close fences synchronously. No retry/queue:
a concurrent caller joins the pending original with its own signal and deadline.
Hard 5 s budget covers preflight/read/decode/final return. Shared mailbox and frame
codecs enforce extent/hash/shape/size/identity; revision equals publishedSequence.
Expected scope/epoch/subset are mandatory. Capture/source/published age<=LIVE_METRIC_FRESH_MS (10 s); no future timestamp.
Scalar revision/source/end/time/coalescing/digest state fences regressions and
altered repeats/overlapping windows. Unchanged polling keeps the original producer timestamp; no age
refresh; a monotonic expiry also protects against a frozen wall clock. No metric corpus or subscriber registry. A mailbox frame carrying `final` is refused:
only the supervisor marks the end (decision 048). One reader per retained owner.
Supervisor derives approval once from the validated immutable Offer via trusted
installed policy; transport/live-metrics.ts exposes authenticated reads. An approved
image/digest alone does not authorize a self-declared subset or epoch.
Checks: agent/test/live-metrics; Node types and changed lint.
V2 mailbox payloads require gzip. Verify envelope extent/hash first, then gunzip
with maxOutputLength65536 before the unchanged DTO/approval/freshness fences.
No plaintext fallback; both compressed and decoded payloads remain hard bounded.
A frame `target` block must match approval.targetIntervalMs (from the validated
config), else `target`; shape/age/order checks live in the shared snapshot codec.

Optional archive prefixes share the approved frame scope/epoch/subset authority.
Retained ordering captures an independent deeply immutable prefix; returned frame
mutation cannot change it. IDs remain fixed, count/extents/end advance together,
and equal counts retain exact hashes/extents. Omitted frames preserve the previous
prefix baseline. Prefix evidence grants no sealed-output or public history access.
Nested target hints also require the independently approved sampler interval.
Their UUID/interval/count/extent/hash baseline is detached and survives nested or
whole-prefix omission. Advancing counts require growing bytes; equal counts keep
exact hashes. These hints do not yet authorize native target-file reads.
