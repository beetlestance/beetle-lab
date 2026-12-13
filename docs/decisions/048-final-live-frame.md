# Decision 048: The last live frame stays readable, marked final, while a run collects

Status: accepted on 13 December 2026. It adds to
[decision 026](026-live-metric-freshness-budget.md), which said the public snapshot
schema is unchanged: `LiveMetricSnapshot` gains one optional field.

## Decision

When the engine exits on its own, the agent stops reading the live mailbox but keeps the
last frame it verified while the engine ran. Until it retires the attempt, which happens
once the run's output is collected, the agent answers a live read with that frame plus
`final: true`. Every such answer carries a fresh `X-Beetle-Live-Fresh-For-Ms` budget, up
to `LIVE_METRIC_FRESH_MS`, measured from the read, because nothing newer can follow it.
The backend relays it unchanged as a 200. Only the agent sets `final`: a mailbox frame
that carries it is refused.

A final frame does not expire in the browser. The browser stops polling and shows the
figures under "Run finished: collecting results" until the run leaves `active`.

These cases keep the honest error (503 `storage_unavailable` on the public route):
no frame was verified while the engine ran (nobody was reading, or the agent restarted);
the run was cancelled or the engine was stopped; or the container is missing.

## Why

The run stays `active` for 6 to 8 s after k6 exits, until its output is collected. Before,
live reads in that gap failed. The live screen lost its numbers, and the short-control
profile counted 3 to 4 unavailable reads per reader in each run. The last verified frame
is still the best available view of the run. Calling it final tells the reader that the
figures are complete, not stalled.

## Alternatives

- Stop reading live once the engine exits: rejected. The browser cannot see an exit that
  the agent has not yet reported, so the gap would remain, and the screen would still
  have nothing to show.
- Answer with the last frame under its original expiry: rejected. Most frames would
  expire inside the gap, so the screen would flicker to "expired".
- Mark the frame with a response header instead of a body field: rejected. The generated
  API client exposes only the body, and the harness reads frames through it.

## Consequences

The agent keeps one frame of at most 64 KiB per attempt, never a history. Exit ends
mailbox and history IO at once, as before. Repeated final answers do not renew the
measurement: the frame keeps its producer timestamps, and the browser compares it with
the window it repeats while ignoring `final`.
