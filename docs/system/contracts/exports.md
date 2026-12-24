# Exports

A standalone export turns one immutable suite revision into a portable k6 script
without running a test. Metadata (`app/src/application/exports`, `export-runtime`,
`app/src/adapters/outbound/sqlite/export-jobs`) owns durable intent, reconciliation
and publication; the agent owns admission, staging and physical lifetime under a
distinct purpose; the engine (`engines/k6/export`, `engines/k6/wrapper/export`)
compiles, builds and seals the script; `contracts/src/export-job` owns the values.

## Public surface

All routes sit under `/api/v2/organizations/{organizationId}/workspaces/{workspaceId}`
and use the authoring session, origin and CSRF policy. Shapes: `contracts/api/v2/export-jobs.schema.json`.

| Operation           | Route                                        | Reply                                                     |
| ------------------- | -------------------------------------------- | --------------------------------------------------------- |
| Submit              | `POST /revisions/{revisionId}/exports`       | 202 `ExportJob`                                           |
| Submit from a run   | `POST /runs/{runId}/exports`                 | 202 `ExportJob`                                           |
| List                | `GET /exports`                               | `ExportJobPage`, ≤ 262144 B                               |
| Latest for revision | `GET /revisions/{revisionId}/exports/latest` | `LatestRevisionExport`, ≤ 65536 B                         |
| Revision script     | `GET /revisions/{revisionId}/script`         | `RevisionScript` (`revision-script.schema.json`), ≤ 2 MiB |
| Read                | `GET /exports/{exportId}`                    | `ExportJob`, ≤ 32768 B                                    |
| Cancel              | `POST /exports/{exportId}/cancel`            | `ExportJob`                                               |
| Profiles            | `GET /exports/profiles`                      | installed export profiles                                 |
| Download            | `GET /exports/{exportId}/content`            | script bytes; ranges honoured, `If-Range` on the SHA-256  |

The UI offers export only when an installed profile advertises the export
capability, and downloads only a `ready` job's native publication. Submission is
rejected before mutation when `maximumBuildBytes + 64 KiB control + 8 KiB result`
exceeds the budget's `outputBytes` (`app/src/application/exports/intent.ts`).

A run export (`app/src/application/exports/run.ts`) reads the run in the exact
workspace, then submits its revision, engine profile, budget and execution policy
as an ordinary revision export; a missing or foreign run is not-found. Omitted
options become the run's timeout and the largest script the run's output budget
allows (`exportScriptBytes`, 64 MiB at most). A build holds the data twice (the
plan and the bundle), so an export whose text and CSV files exceed half its script
limit, or 24 MiB, is refused at submission (JSON files are written compactly and
are left to the engine). That check does not guarantee success: escaping and CSV
column names grow the data, and a script over its limit then fails in the engine
as `failed` / `output_limit`. The job records no run ID. The result header's
**Export script…** starts it and follows that job (`web/src/features/exports/RunExport.tsx`).

The latest lookup checks revision existence in the exact workspace and returns
`{scope, revisionId, job}`; `job: null` means the revision has no export. Missing or
foreign revisions are not-found. An index added by migration 035 reads one job by
immutable acceptance order (`queue_order DESC`), including failed/cancelled jobs;
it does not scan workspace pages or depend on UUID/time order. Backend wire and
SDK validate the wrapper, nested scope/revision and existing job state semantics.
The Script view uses this lookup and rejects a followed job from another revision.
Restored history permits this read without opening mutation paths.

## Revision script read

`getRevisionScript` (`app/src/application/exports/script.ts`, route
`app/src/adapters/inbound/http/exports/script.ts`) returns the generated plain k6
JavaScript of a revision without creating anything. Generation stays in the admitted
export container ([decision 025](../../decisions.md#025-standalone-export-is-a-distinct-admitted-purpose)):
the backend has no compiler or builder, so a synchronous build is impossible. The read
serves the **newest ready** export of the revision instead, so a newer failed,
cancelled or running job does not hide it; `source: null` means none is ready.

| Rule    | Behaviour                                                                                                                                                                             |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scope   | revision existence in the exact workspace; missing or foreign is not-found; restored history may read                                                                                 |
| Secrets | a revision declaring secrets is refused with `invalid_value`, the same check as submission                                                                                            |
| Lookup  | migration 043 partial index `exports_revision_ready` (`state='ready'`, acceptance order); never a page or state scan                                                                  |
| Bytes   | the published file through the shared byte owner, one request at a time, 30 s lifetime; size and SHA-256 must match the job; strict UTF-8 (clients recheck count, digest and SHA-256) |
| Size    | inline `script` only up to 1 MiB (`REVISION_SCRIPT_INLINE_BYTES`) and while the escaped reply fits 2 MiB; otherwise `script: null` and the content route serves it                    |

The Script view uses it only while the latest job is not ready, showing that script
read-only beside Prepare script (`web/src/features/suite-script/EarlierScript.tsx`).

Optional diagnostic times preserve old receipt replies: `madeAt` comes from the
ready artifact's retained seal time; `lastAgentReportAt` is backend wall time of the
last changed, validated snapshot (migration 036; old records stay null). Identical
polls and state-only reconciliation do not advance it. Neither is a heartbeat,
ordering, scheduling or cleanup authority; independent clocks may move backwards.
Current reads override original intent fields and reject invalid stored times.

## Job states

```
queued -> dispatching -> generating -> publishing -> ready
  any nonterminal -> failed | cancelled | unknown
```

| Rule         | Behaviour                                                                                                                                                                                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Replay       | receipt-first: an exact logical replay returns the original job before current eligibility is checked; allocated IDs and time are excluded from create identity; cancel identity includes the job ID                                                                                                               |
| Create       | one transaction captures revision, config and input pins, settings versions, installed profile and the complete assignment; the new job is `queued` with no reason                                                                                                                                                 |
| Cancel       | monotonic; it never erases a possible delivery, and terminal release waits for original-work and container quiescence                                                                                                                                                                                              |
| Cancelled by | optional `cancelledBy`: `user` from cancelExport, `system` when an agent snapshot first reports a cancellation the backend did not request (its own deadline, output, integrity or shutdown stop); set in the same write as `cancellation_requested`, immutable, never filled for older rows (migration 043 guard) |
| Unknown      | ambiguous delivery, IO or stop stays `unknown` and charged; no terminal result is invented                                                                                                                                                                                                                         |
| Verdict      | no Run, target contact, assertion or performance verdict is synthesised                                                                                                                                                                                                                                            |

## Assignment

`StandaloneExportAssignment` (runner v1) is a closed, separately tagged envelope
that wraps an unchanged `Offer`; it is deliberately not an Offer, and performance
intake rejects it.

| Field rule          | Value                                                                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Purpose             | `standalone_export`, version 1, export and request UUIDs, revision UUID and digest                                                           |
| Capabilities        | `requiredCapabilities` contains k6 config version 1 and `standalone-export-v1`                                                               |
| Secrets             | explicit `secretReferences` array that must be empty; refused before hashing or admission, and again by the compiler (`unsupported_secrets`) |
| `maximumBuildBytes` | 1..64 MiB, covers simultaneous compiler, plan and script scratch                                                                             |
| `scriptTimeoutMs`   | 1..172800000 ms; limits the downloaded test, not the build                                                                                   |
| Size                | ≤ nested Offer allowance + 8 KiB; nested Offer and config are revalidated separately                                                         |
| Digest              | SHA-256 of `beetle-lab.standalone-export-assignment.v1\n` + canonical JSON of every field except the digest                                  |

The whole-job Offer timeout bounds the build. The 8 KiB result and 64 KiB control
reservations sit inside `Offer.outputBytes`; no capacity is invented. A digest is
content integrity, never admission or authentication.

## Result

`StandaloneExportResult` is ≤ 8 KiB, sealed with the shared seal core under the
separate prefix `beetle-lab.standalone-export-result.v1\n`; engine-result golden
bytes stay unchanged.

| Status                | Requirements                                                                                                                                                                                               |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `succeeded`           | reason null; exactly one `standalone-k6-script` artefact at `standalone/suite.js`; `buildUsage` known with bytes ≤ peak ≤ `maximumBuildBytes`; artefact bytes equal build bytes; artefact time ≤ seal time |
| `failed`, `cancelled` | artefact null; fixed reason (`unsupported_secrets`, `invalid_input`, `build_failed`, `output_limit`, `deadline`, `clock_fenced`, `input_integrity`, `publication_failed`); usage known or null             |

A container stopped by its memory limit sends no result. The backend ends that job as `failed` / `memory_limit` from
the exit evidence (`app/src/adapters/outbound/sqlite/export-jobs/absence.ts`).

`captureStandaloneExportResult` binds the full assignment, usage, file and time;
`verifyStandaloneExportResultSeal` alone proves structure only. Timestamps must be
finite before they are ordered.

## Agent admission and purpose

| Rule       | Behaviour                                                                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Intake     | a private export intake captures the assignment and the approved installed profile; normal Offer intake stays performance-only                                                                                                 |
| Durability | Journal migration 015 stores an immutable `execution_purpose` (`performance` or `standalone_export`) with the assignment and digest, atomically with the accepted Offer                                                        |
| Conflict   | same scope and attempt with a missing or changed purpose or digest conflicts; recovery derives purpose from the stored record, never from a request codec                                                                      |
| Staging    | reserves exact `offer.json` and `assignment.json` bytes, manifest, pinned inputs and the original output allowance; `assignment.json` sits in the read-only input root; ordinary staging rejects an unexpected assignment file |
| Dispatch   | needs a trusted installed image with `standalone-export-v1` and a fixed export entrypoint; purpose and digest are bound into the runtime specification; profile environment cannot override them                               |
| Result     | a distinct `export.result` event and `export-result.json`; attempt snapshots keep `exportResult` apart from `EngineResult`; cross-purpose events and results are rejected before mutation                                      |

Queue, capacity, reservation and the physical supervisor are shared with
performance runs. Failed or unknown work stays charged until physical stop and
native collection or retirement proof. Export originals reserve cleanup control at
admission, but no export retirement exists yet: performance retirement refuses export
purpose and backend policy 1 funds only performance Runs, so export agent output stays
retained and charged. Export cleanup must never present itself as a Run.

## Engine generation

| Component                | Contract                                                                                                                                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `exportStandaloneScript` | one `buildRuntimeScript({mode: 'standalone'})` call over trusted compiler output; returns path, bytes and peak bytes only; errors `invalid_input`, `unsupported_secrets`, `build_failed`, `output_limit` with no raw text          |
| `startStandaloneBuild`   | caller signal plus monotonic deadline ≤ 172800000 ms away; one original call, one timer; logical stop is sticky and the result may reject while `settled` still retains the original; never deletes partial output or refunds disk |
| `startExportOperation`   | requires generation 1 and exact canonical Offer equality with staged headers before compiling; compiles once, builds once, rechecks the parent fence between phases                                                                |
| Script custody           | `standalone/suite.js` ≤ 64 MiB; owned 0700 parents, owned 0600 file, one link, stable inode; one 64 KiB buffer, ≤ ceil(bytes / 64 KiB) + 32 reads plus one EOF probe per pass; fsync and every close before the job-root recheck   |
| `runStagedExport`        | opens the assignment through the shared loader with the trusted runtime digest; no k6 child or target collector                                                                                                                    |

A timeout or cancel never fabricates file absence or a refund; cleanup failure stays
explicit until physical stop. Only verified native custody publishes the file.
The script embeds the revision's inline datasets and request bodies, so it is as
sensitive as the suite itself.

Fresh export submission retains live installation-capacity validation; run enqueue
uses installed policy only. A refusal from a lapsed observation waits up to 2 s for
the next accepted one and is tried once more (settings reads and changes alike). Export receipt replay still precedes that validation.

## Metadata, accounting and publication

| Rule           | Behaviour                                                                                                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Separation     | export rows are not Runs; no synthetic Run and no export UUID in `EventBinding.runId`; metadata migration 015 is unrelated to Journal 015                                                      |
| Charge         | 3 MiB metadata per job (`EXPORT_METADATA_BYTES`) plus the payload maximum, reserved before possible delivery against shared installation storage                                               |
| Binding        | a purpose-tagged export output binding (export ID, attempt, Journal authority) in its own file-identity namespace; one byte store and transfer owner serve runs and exports                    |
| Reconciliation | `startExportRuntime` takes ≤ 8 candidates and ≤ 2 step originals; claims persist before Offer IO; retries reuse the same assignment and authority; no new attempt after a lost acknowledgement |
| Publication    | only after the attempt is exited with admission released, or admission rejected; transfer result and settlement are both awaited                                                               |
| Absence        | `source_absent` needs an authenticated agent absence proof; it settles backend custody only and never authorises agent purge or ACK                                                            |
| Pins           | input pins stay held until exact producer retirement, including unknown and cancelled jobs                                                                                                     |

Backend publication or absence does not prove agent producer retirement. No browser
path, clock timeout or current capability creates physical authority.

## Browser script limits

New revision exports inherit the effective workspace run timeout as their standalone
script limit (at most 48 hours; larger defaults are refused, never clamped). This is
separate from the export build lifetime. The ready dialog reports the persisted job
option; preparing again creates a new job and never changes an existing script.
Unknown acceptance replays the captured request, including its original time limit.
The advanced form starts from the same setting and accepts an explicit override.

## Browser downloads

Ready export controls [verify exact bytes and SHA-256](verified-export-download.md)
before requesting a browser save. Their separate 64 MiB profile does not raise the
inline viewer's 1 MiB limit. Scope retirement cancels presentation; save handoff
is not a claim that the browser wrote a file.

## Related

- [Results](results.md)
- [Decision 009: result seal](../../decisions.md#009-engine-result-content-seal)
- [Decision 006: agent staging](../../decisions.md#006-agent-staging-paths-and-pre-write-accounting)
- [Decision 025: standalone export purpose](../../decisions.md#025-standalone-export-is-a-distinct-admitted-purpose)

## Anchors

| Code                                               | Reviewed       |
| -------------------------------------------------- | -------------- |
| `contracts/src/export-job/`                        | `ee5dbee9e357` |
| `app/src/application/exports/`                     | `105092c23215` |
| `app/src/application/export-runtime/`              | `f2759b774660` |
| `app/src/adapters/outbound/sqlite/export-jobs/`    | `92d18bc3f18a` |
| `app/src/adapters/outbound/sqlite/migration035.ts` | `44762d1ad5ac` |
| `app/src/adapters/outbound/sqlite/migration043.ts` | `4541acf149de` |
| `app/src/adapters/inbound/http/exports/script.ts`  | `270adea5d32a` |
| `web/src/features/suite-script/EarlierScript.tsx`  | `1636750b1a8a` |
| `contracts/src/api/export-latest.ts`               | `1f307358b153` |
| `web/src/features/exports/prepare.ts`              | `4f600d24a45a` |
| `web/src/features/exports/Form.tsx`                | `e22238cb12ce` |
| `web/src/features/exports/ExportDialog.tsx`        | `6e7458341a79` |
| `web/src/features/exports/RunExport.tsx`           | `ac8b54dd7910` |
| `engines/k6/export/`                               | `120bf16f289c` |
| `agent/src/journal/migration015.ts`                | `e43499b5bd89` |
