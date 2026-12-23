# Run retry

A retry is a new Run made from an ended Run's recorded inputs
([decision 050](../../decisions.md#050-a-retry-is-a-new-run-with-the-same-inputs)). The source Run is read, never
written: its state, outcome, version, attempt, outputs, pins and history stay as they were, and
every one-attempt invariant of the [run lifecycle](run-lifecycle.md) holds for both Runs.
Nothing retries automatically.

## Request

`POST …/workspaces/{workspaceId}/runs/{runId}/retry` (`retryRun`, body `RetryRunRequest`:
`scope` and `requestId` only, at most 64 KiB) returns 202 with the new Run after the receipt
transaction commits. Route and body scope must match (otherwise a scoped not-found). The body
carries no revision, profile, budget, policy or note: a client cannot change what is copied.

## Inputs copied

| New Run field                                         | Value                                                                                                    |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `suiteId`, `revisionId`, `revisionDigest`             | The source Run's, after checking the revision row still has that digest and suite                        |
| `budget`, `executionPolicy`, `settingsVersions`       | The source Run's snapshot, exactly; current settings and history are not re-read                         |
| `engine`                                              | The installed pin for the source's `engine.profileId`, bound to the revision's engine and config version |
| `retryOf`                                             | The source Run's ID                                                                                      |
| `id`, `activeAttemptId`, `requestedAt`, `requestedBy` | Fresh allocations and this admission's requester label                                                   |
| `note`                                                | None (note version 0)                                                                                    |

After an upgrade that changed a profile's engine image, the retry runs on the installed image,
so its `engine.imageDigest` can differ from the source's; every other input is the same.

A run made in an environment copies that run's stored configuration and values, after the role, type, confirmation,
archive, prod-address, rate-limit and duration-limit checks of today; a protected one needs `expectedDigest`. In a `local` environment the retry instead resolves the
revision again with the values and agent of the person retrying ([environments](environments.md)).

## Admission

The metadata transaction is `createRun`'s ([intake](run-lifecycle.md#intake)), receipt first:

1. A stored workspace `requestId` receipt with the same digest returns the original reply and
   IDs. The digest covers the operation kind, the source Run ID and the request, never the fresh
   IDs or time; another source, another body or another operation under the same ID conflicts.
2. Workspace visibility, then the source Run (scoped), the revision and every published input
   pin, then the installed policy, profile and queue bound.
3. Insert run (`queued`, version 1), attempt 1, Offer, execution intent, cleanup control and
   outbox exactly as `createRun` does, store the reply in the receipt and commit.

The upgrade fence (503 `upgrade_pending`), a file stall (503 `storage_stalled`), low data-root space
(503 `capacity_unavailable`, decision 053) and an unreachable external store (503 `storage_unavailable`) refuse it before the body, as they refuse
`createRun`. A refusal writes no run, attempt, outbox or receipt.

| Source or installation                                                                                         | Result                                       |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `queued`, `dispatching`, `active` or `finalizing`                                                              | 409 `conflict`, reason `active`              |
| `finished`, `cancelled` or `errored`                                                                           | Accepted (a passed run can run again)        |
| Admitted for removal (a deletion intent exists)                                                                | 409 `conflict`, reason `cleanup_in_progress` |
| Missing, in another workspace, or the workspace is retired                                                     | 404 `not_found`                              |
| Revision or an input pin no longer published                                                                   | 404 `not_found`                              |
| Revision row's digest or suite differs from the recorded one                                                   | 503 `storage_unavailable` (corrupt record)   |
| Profile no longer in the installed policy's supported profiles                                                 | 422 `invalid_value` (settings field)         |
| Profile no longer installed, or the recorded budget is above today's per-run ceilings or organisation capacity | 503 `capacity_unavailable`                   |
| Installation queue full                                                                                        | 503 `storage_unavailable`                    |

No new error code was added. Retrying a terminal retry is allowed; its `retryOf` names the Run
it copied, not the first one.

## Reads

`Run.retryOf` is the source Run's ID on a retry and `null` on every other Run; replies stored
before it existed omit it, which means the same. It lives in the immutable run snapshot, so no
migration was needed. The source may later be removed by retention or reclamation; `retryOf`
then names a Run that reads as not found. The generated client checks that a `retryRun` reply
is a new queued Run whose `retryOf` is the route's Run.

## Web

On a terminal run's result view, **Run again** calls `retryRun` with a fresh `requestId`, then
opens the new Run; an unknown outcome allows only the identical replay. Reasons `active` and
`cleanup_in_progress` get their own sentence. A retried Run's context line (live and result
views) ends with "Retry of run `xxxx`", linking to the source.

## Anchors

| Code                                            | Reviewed       |
| ----------------------------------------------- | -------------- |
| `app/src/adapters/outbound/sqlite/run-retry.ts` | `6688b4a28d69` |
| `app/src/adapters/outbound/sqlite/runs.ts`      | `e6d9ccff7174` |
| `app/src/application/runs/retry.ts`             | `5e45497126f7` |
| `app/src/adapters/inbound/http/runs/index.ts`   | `ce1d4be4b546` |
| `app/src/bootstrap/storage-admission.ts`        | `b87f8498079b` |
| `contracts/api/v2/run-requests.schema.json`     | `717297035afd` |
| `contracts/api/v2/run.schema.json`              | `ec0909e1af3a` |
| `contracts/src/api/client/run-ownership.ts`     | `d08d4f5088a4` |
| `web/src/features/runs/result/ResultHeader.tsx` | `086e5075cf03` |
| `web/src/features/runs/RetryOf.tsx`             | `a08cba1676db` |
