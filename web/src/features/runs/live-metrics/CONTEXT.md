# Browser live metrics

Public RunLiveMetrics is selected only for the requested active Run; finalizing/
terminal detail uses sealed historical metrics. Scope/run/attempt/session changes
retire display leases immediately. Document visibility pauses reads and values.

LiveMetricReads owns <=2 actual fetch/body/hash originals, <=64 KiB/4096 fragments,
fatal UTF8, subset and canonical-frame WebCrypto hashes, fixed same-origin UUID
route and five-second deadline. The required freshness header is 1..LIVE_METRIC_FRESH_MS (10000) ms;
request-start monotonic time plus this budget bounds fetch/body/hash work. Source
UTC is never compared with browser UTC, and receipt never renews expiry.
Abort retains ignored originals and late-body cancellation through actual cleanup.
The shared responseBody owns stream cancellation/closed/lock cleanup; retained
artifact reads keep exact-length verification through their thin adapter.

Poll only after the prior original settles, then wait 2 s. Waiting visibility resumes
have a five-second display watchdog and one replaceable wake callback, not a queue.
A failed, refused or timed-out read never replaces a frame that is still current;
only its expiry turns it stale, so one 429 or slow hop does not flash Reconnecting.
A `final` frame (decision 048) never expires and ends polling; its fingerprint omits
`final`, so a final repeat of the shown window is an unaltered repeat and nothing may
follow it. Scalar position checks ordering and altered repeats; unchanged frames cannot renew
monotonic expiry if wall time freezes. Figures come from the latest 20-series
window; the live view (runs/live) also keeps a bounded client-side history of
at most 900 received frames for its charts. Missing values, exclusions,
coalescing and upstream coverage remain explicit.

Tests: live-metrics read/position/lifecycle/detail and target-observation read cases.
Real browser qualification and packaged native activation are separate evidence.
