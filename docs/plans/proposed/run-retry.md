# Explicit run retry

Status: proposed on 13 December 2026, awaiting approval. Not started. Decided as plan only in
[decision 047](../../decisions/047-capacity-event-stream-and-run-retry.md): it changes run and
attempt identity, outputs, the event journal, ownership checks and reclamation together, and
needs migrations and a runner contract change the agent must accept.

## Goal

`POST …/runs/{runId}/retry` (body: `scope`, `requestId`, `expectedVersion`) starts a new attempt
of the same Run from the same immutable Offer inputs (revision, profile, budget, policy, settings
snapshot), so a Run that ended `errored` or `cancelled` for a transient reason can run again
without a new Run, history row or pin. A retry is always an explicit user action; nothing retries
automatically.

## What holds one attempt today

| Owner                     | Assumption                                                                                                                                                                                                                              |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public Run                | Terminal Runs never reopen; `activeAttemptId` is set at intake and never moves; `Run.version` increments only on public change                                                                                                          |
| Metadata schema           | `attempts.ordinal` allows more than 1 and `UNIQUE(run_id, ordinal)` holds, but intake writes ordinal 1 only; `runs.history_summary_json` is bound to `active_attempt_id` (migration 018)                                                |
| Generation                | `RunEventPage.generation`, event and artifact cursors and nine runner v1 schemas are `const 1`; `event_cursors`, `run_events` and the agent journal (`admission-store`, `fresh-refusal`, delivery receipts) store or check generation 1 |
| Outputs and settlement    | Allocation, slots, finalization, absence closure, deletion intents and stopped history are keyed by attempt; settlement finalizes the Run from its one attempt                                                                          |
| Reclamation and retention | [Decision 034](../../decisions/034-retired-namespace-reclamation.md) reclaims only Runs with exactly one attempt; retention previews and deletion count one allocation per Run                                                          |
| Reads                     | Result, artifacts, metrics, live and stopped history, exports (`createRunExport`) and comparison bind the active attempt; clients check attempt ownership                                                                               |

## Decisions to take before building

1. **Attempt, not generation.** A retry is a new attempt (new `attemptId`, next ordinal, a fresh
   Offer with its own `intentDigest`) with generation 1 inside it. The runner protocol already
   keys everything by attempt, so the agent sees an ordinary new Offer and the `const 1`
   generation pins stay. This is the main reason the change is tractable.
2. **Reopening.** A retried Run leaves its terminal state for `queued` with outcome `pending`.
   This amends "terminal Runs never reopen" to "never reopen except by an explicit retry, which
   records the previous attempt's terminal facts in an immutable attempt history". Alternative:
   a new Run linked to the old one (`retryOf`), which keeps every invariant and changes only
   history grouping. It must be weighed first: it may deliver most of the value with none of the
   risk below.
3. **Which Runs.** Only `errored` and `cancelled` Runs, never `finished`, never while any output
   of the previous attempt is unsettled (`event_pending`, absence closure pending), and never a
   pinned Run being deleted or a Run in a retiring workspace.
4. **Old attempts.** Keep their outputs, readable by `attemptId`, charged until retention removes
   them; the Run's charge is the sum. Retention and deletion walk every attempt.

## Phases

Each phase is its own pull request with its own migration step and test from the upgrade floor
([decision 043](../../decisions/043-upgrade-floor.md)).

1. **Read model.** `attempts` gains a terminal snapshot of each superseded attempt; `Run` gains
   `attemptOrdinal` and an optional `previousAttempts` summary (bounded, at most 16). All reads
   keep using the active attempt. Migration only adds columns. No behaviour change.
2. **Multi-attempt reclamation and retention.** Retention previews, deletion and decision 034
   reclamation iterate attempts; allocation accounting sums them. Tests with synthetic
   two-attempt Runs written by fixtures, before any route can create one.
3. **Retry intake.** One metadata transaction, receipt first like `createRun`: check state,
   settlement and pins; build the new Offer from the Run's snapshot; insert the attempt (next
   ordinal), execution intent, cleanup control and outbox; move `active_attempt_id`; reset state
   and outcome; bump `Run.version`; store the receipt. Upgrade fence and storage stall refuse it
   as new work. History summary and counts recompute for the new attempt.
4. **Clients.** Contracts and the client accept a moving `activeAttemptId` (event, artifact and
   metric reads already bind the attempt, so an old cursor is refused and a fresh read starts);
   the run event stream ends with a new `attempt_changed` end reason; the web app adds Retry on
   eligible Runs and shows attempt history.

## Verification

- Property tests over attempt sequences: settlement never finalizes a Run from a superseded
  attempt; ownership checks reject cross-attempt pages; replays of the same `requestId` return
  the original reply.
- Recovery: kill the backend between retry commit and first dispatch; restore a backup taken
  between attempts; upgrade from the floor with two-attempt Runs present.
- A Compose qualification run that retries a cancelled run and compares both attempts' results.

## Open questions

- Is a linked new Run (decision 2's alternative) enough for users? If yes, retire this plan.
- Should exports created from the first attempt stay linked to it or to the Run?
- How many attempts per Run: 16 keeps every summary bounded; is fewer better?
