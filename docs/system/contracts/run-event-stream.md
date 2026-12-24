# Run event stream

`GET /api/v2/organizations/{organizationId}/workspaces/{workspaceId}/runs/{runId}/events/stream`
is a server-sent-events view of [run event reads](public-api.md#run-event-reads)
([decision 047](../../decisions.md#047-public-capacity-a-resumable-run-event-stream-and-run-retry)). It sits outside the
JSON catalogue: `apiStreamOperations` (`contracts/src/api/event-stream.ts`) documents it in the
reference downloads, `RUN_EVENT_STREAM_LIMITS` holds its bounds, and
`app/src/adapters/inbound/http/run-event-stream/` serves it beside `listRunEvents`.

## Source and position

- The same session guard (cookie; GET, so no CSRF header), the same scoped `RunEventReader`,
  pages of at most 100 events and 262,144 bytes, and the same application validation
  (`runEventPageMatches`). No new storage path, ACK, refund or mutation.
- Each `run_event` frame carries one event of the active attempt as compact JSON in one `data:`
  line; its `id` is the `listRunEvents` cursor positioned after that event's `seq`.
- The start position is the `Last-Event-ID` header, else the `cursor` query
  (`RunEventStreamQuery`, no other field), else the start. A malformed or foreign position is 400
  `malformed_request`, as for `listRunEvents`. Durable events are contiguous, so resuming from an
  id neither skips nor repeats an event.

## Lifecycle

| Step                 | Behaviour                                                                                                                                                                                            |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admission            | At most 8 open streams per backend; the next is 429 `rate_limited`. Counted before the first read                                                                                                    |
| First read           | Through the shared lane, then `getRun`. A refusal is the normal JSON `ApiError` (for example 503 `storage_unavailable` for a `queue_full` that outlasts the store's short wait); nothing is streamed |
| Nothing to stream    | A terminal Run with no event after the position answers 204, which stops `EventSource` reconnecting                                                                                                  |
| Open                 | 200 `text/event-stream; charset=utf-8`, `no-store`, `X-Accel-Buffering: no`, `nosniff`; first frame `retry: 2000`                                                                                    |
| Following            | A behind stream reads again at once; a caught-up one waits 1 s. Every read of every stream passes one serialized lane, so streams hold at most one of the worker's two large-operation slots         |
| Heartbeat            | A `: heartbeat` comment when nothing was written for 15 s, under the bundled proxy's 35 s read timeout                                                                                               |
| Busy                 | A retryable refusal (`storage_unavailable`, `capacity_unavailable`) skips the tick; the 20th in a row sends `error` (`RunEventStreamError`) and closes                                               |
| Other read failures  | One `error` frame with a closed code (`malformed_request`, `not_found`, `internal_error`, …) and `retryable: false`, then close                                                                      |
| Run end              | Terminal Run and two caught-up reads a poll apart at the same `durableThrough`: `end` (`RunEventStreamEnd`: state, coverage, `durableThrough`, `resumeCursor`), then close                           |
| Lifetime             | After 5 minutes a `: reconnect` comment and close, without `end`; the client reconnects through the guard with `Last-Event-ID`                                                                       |
| Client gone or close | The response closing aborts the stream; backend shutdown (`preClose`) aborts every stream                                                                                                            |

- `end` is the stream's view, not proof of event completeness: a terminal Run never implies event
  durability ([run delivery](run-delivery.md#event-custody)). Coverage and `listRunEvents` stay
  authoritative; a client that needs certainty reads from `resumeCursor`.
- A slow client that does not drain within 30 s is closed; the stream never buffers without bound.
- Clients close the `EventSource` on `end`; on `error` with `retryable: true` they may reconnect.

## Web client

`web/src/features/runs/timeline/` opens one `EventSource` per Run attempt, shared by every panel
that reads its events, from the cursor of its `listRunEvents` bootstrap. It only opens for a Run
first seen live, and never for a read-only session.

| Stream state     | Web behaviour                                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Connecting       | The 2 s `listRunEvents` poll keeps running until the stream opens                                                                                |
| Live             | Polling stops; each frame is checked against the Run attempt and folded into the timeline; a skipped `seq` is read back                          |
| Reconnecting     | After the 5-minute close or a dropped connection; the browser resumes with `Last-Event-ID`                                                       |
| Busy             | A retryable `error` frame; shown until the browser reconnects                                                                                    |
| Ended            | `end` closes the stream; one `listRunEvents` read stays authoritative                                                                            |
| Refused / failed | A refused open or reconnect (any non-200, including 204 and 429), a non-retryable `error` or an invalid frame: back to 2 s polling for this view |

The stream closes while the page is unfocused, as polling pauses, and reopens from the cached cursor.

## Related

- [Public API](public-api.md), [Run delivery](run-delivery.md), [Web UI](web-ui.md)

## Anchors

| Code                                               | Reviewed       |
| -------------------------------------------------- | -------------- |
| `app/src/adapters/inbound/http/run-event-stream/`  | `485b83fa8993` |
| `contracts/src/api/event-stream.ts`                | `983be9fdcb17` |
| `contracts/api/v2/run-event-stream.schema.json`    | `2ec4b88ec185` |
| `web/src/features/runs/timeline/stream.ts`         | `7be28776b408` |
| `web/src/features/runs/timeline/useEventStream.ts` | `9b6730487731` |
