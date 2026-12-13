# Run event stream

registerRunEventStreamRoute (index.ts) serves the server-sent events view of listRunEvents
(decision 047) under the run routes' guard. The handler admits at most maxStreams before the
first read, reads the first page and the Run as normal JSON-erroring calls (a refusal is an
ApiError, nothing streamed; a terminal Run with nothing after the position is 204), then hands
a PassThrough body to Fastify and runs pumpRunEvents in the background.

pump.ts follows durable events: immediately while nextCursor is set, else every pollMs; ends
with an end frame once the Run is terminal and two caught-up reads a poll apart share
durableThrough; tolerates busyTicks consecutive retryable refusals, then one error frame;
ends after lifetimeMs with a reconnect comment. Frame ids are listRunEvents cursors (frames.ts).
lane.ts serializes every stream's reads so streams hold at most one large metadata slot.
Heartbeats run on a timer; a client that does not drain within two heartbeats is closed.
preClose aborts every stream. classify is composition's storage bridge; HTTP never imports
SQLite. Contract: docs/system/contracts/run-event-stream.md.
Focused checks: npx vitest run app/test/run-event-stream app/test/run-events/stream.test.ts
