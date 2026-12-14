# Decision 047: Public capacity, a resumable run event stream, and run retry

Status: accepted on 13 December 2026. Covers three Public API rows of the backlog.
The capacity `reason` list is amended by [decision 051](051-capacity-names-the-store.md).
Capacity and the event stream are built; run retry was decided as plan only (the proposed plan,
`docs/plans/proposed/run-retry.md` at `cf80741d`), then settled as a new Run by
[decision 050](050-retry-is-a-new-run.md).
Behaviour: [public API](../system/contracts/public-api.md#capacity) and
[run event stream](../system/contracts/run-event-stream.md).

## Decision

- **`GET /api/v2/capacity` needs no session.** It answers `accepting` (boolean),
  a fixed `reason` (`upgrade_pending`, `storage_stalled`, `agent_unavailable` or null,
  in that order) and `slots` (`free`, `full`, `unknown`). It is projected from the same
  `getInstallationStatus` value and the upgrade gate, so the two cannot disagree. No
  identifier, path, count, timestamp, measured value or engine appears. It sits in the
  JSON catalogue under `/api/v2`, so the bundled frontend proxy serves it, unlike
  `/health/ready`. One backend-wide fixed window admits 60 reads a minute (the sign-in
  limiter's pattern); the rest get 429 `rate_limited`.
- **`GET …/runs/{runId}/events/stream` is a server-sent-events view of
  `listRunEvents`.** Same session guard, same scoped reader, page bounds and
  `runEventPageMatches` validation; no new storage path, ACK or mutation. Each
  `run_event` frame's `id` is the `listRunEvents` cursor positioned after that event, so
  `Last-Event-ID` (which wins over a `cursor` query) resumes at the exact sequence:
  no gap, no duplicate. Durable events are contiguous, so this holds across reconnects.
- **Bounds.** At most 8 open streams per backend (the next gets 429 before any byte).
  All streams share one serialized read lane, so together they hold at most one of the
  metadata worker's two large-operation slots and never starve event ingestion. A caught-up
  stream reads once a second, a behind one immediately. A heartbeat comment every 15 s
  stays under the frontend proxy's 35 s read timeout. A stream lives 5 minutes, then ends
  without an `end` frame, so the browser reconnects through the session guard again.
- **Busy reads.** A refused first read is the normal JSON `ApiError` (for example 503
  `storage_unavailable` while two large operations run) and nothing is streamed. In a
  stream, a retryable refusal skips that tick; 20 in a row (about 20 s, beyond the 6–8 s
  settle window in the backlog) send one `error` frame and close, and the client resumes.
- **Run end.** Once the Run is terminal and two caught-up reads a poll apart see the same
  `durableThrough`, the stream sends `end` (state, coverage, `durableThrough`,
  `resumeCursor`) and closes. Opening a stream whose Run is terminal with nothing left
  answers 204, which stops `EventSource` reconnecting. A terminal Run never proves event
  completeness ([run delivery](../system/contracts/run-delivery.md#event-custody)): `end` is
  the stream's view, and `listRunEvents` stays authoritative.
- **Run retry is not built here.** See below.

## Why retry is plan only

A retry means a second attempt under one Run. Today the metadata schema allows attempt
ordinals above 1, but every other owner assumes one attempt with generation 1: the
`RunEventPage`, cursors and nine runner contracts pin `generation` to 1; terminal Runs
"never reopen" ([run lifecycle](../system/contracts/run-lifecycle.md#run-states)); finalization,
output allocation, event custody, results, history summaries and exports bind the active
attempt; and reclamation ([decision 034](034-retired-namespace-reclamation.md)) admits only
single-attempt Runs. Changing these together needs migrations, a runner contract change the
agent must accept, and an upgrade path from the floor. A partial version would put two
attempts beside invariants written for one, which is worse than none.

## Alternatives

- **WebSocket**: rejected. It needs a CSRF story for the upgrade request and a second
  framing; SSE is GET-only, uses the cookie and the existing guard.
- **A push channel from event ingestion**: rejected for now. Polling the durable reader keeps
  one source of truth and needs no ingestion change; the shared lane bounds its cost.
- **Capacity counts** (free slots, queue length): rejected. Counts reveal activity to anyone
  who can reach the port; three closed enums answer "can I submit now".
- **A per-peer capacity limit**: rejected. Behind the bundled proxy every peer is loopback.

## Consequences

- The reference catalogue gains a stream entry beside the binary transfers.
- The web app still polls `listRunEvents`; moving it to the stream is follow-up work.
- A noisy unauthenticated client can use up the capacity window for everyone; it can never
  reach other data or slow the metadata worker beyond 60 small reads a minute.

## Review triggers

Revisit if streams need more than 8 viewers, if event ingestion gains a push signal, or when
the retry plan is approved.
