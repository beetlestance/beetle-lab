# System contracts

Cross-module behaviour that types cannot express: who owns each side of a
boundary, the invariants both sides rely on, limits, ordering and failure
handling. Request and response shapes live in the generated contracts under
`contracts/`; module internals live in each module's `CONTEXT.md`; the reasons
behind choices are in [decisions](../../decisions.md).

Change a contract in the same commit as the code it describes. Each contract ends
with an **Anchors** table naming that code and the hash it was last reviewed
against; when anchored code changes, `npm run check:docs` fails until someone
rereads the contract, corrects it and runs `npm run docs:stamp -- <file>`.

| Implementing or changing                                             | Read                                                    |
| -------------------------------------------------------------------- | ------------------------------------------------------- |
| Backend ↔ agent operations, envelopes, fencing, idempotency          | [Execution protocol](execution-protocol.md)             |
| Installed engines, profiles, configuration schemas, preflight        | [Engines](engines.md)                                   |
| Run states, intake, observation, cancellation, stop                  | [Run lifecycle](run-lifecycle.md)                       |
| Retrying an ended run as a new Run with the same inputs              | [Run retry](run-retry.md)                               |
| Environments: values, resolution, who may run them                   | [Environments](environments.md)                         |
| Dispatch claims, delivery, event custody, scheduling                 | [Run delivery](run-delivery.md)                         |
| Closing a blocked event log so its Run can end                       | [Event recovery](event-recovery.md)                     |
| Producing, staging, transferring and downloading outputs             | [Outputs collection](outputs-collection.md)             |
| Finalising, settling, adopting and deleting outputs                  | [Outputs settlement](outputs-settlement.md)             |
| Removing retained output                                             | [Retirement](retirement.md)                             |
| Releasing the agent's copy once the backend has finalised            | [Copy release](copy-release.md)                         |
| Rebuilding a stopped run's chart from held raw files                 | [Chart worker](chart-worker.md)                         |
| Setting aside one attempt whose stored records disagree              | [Set-aside attempts](set-aside.md)                      |
| Deleting organisations and folders, retiring workspaces              | [Namespaces](namespaces.md)                             |
| Cold backup, historical restore and recovery control                 | [Recovery](recovery.md)                                 |
| Network-access sign-in through OpenID Connect, the owner record      | [OIDC sign-in](oidc-sign-in.md)                         |
| Capacity, reservations, resource observations, timeouts              | [Resources](resources.md)                               |
| Opt-in OpenTelemetry export of own metrics, traces and logs          | [Telemetry export](telemetry-export.md)                 |
| Installing, packaging, starting and identity binding                 | [Installation](installation.md)                         |
| Agents on other hosts: the TLS link, ownership, placement, failure   | [Remote agents](remote-agents.md)                       |
| Running engines through any service that speaks the runner contract  | [Task runner](task-runner.md)                           |
| Offline image upgrade, upgrade fence, pre-activation rollback        | [Upgrade](upgrade.md)                                   |
| Changing an installation's browser origin offline                    | [Origin change](origin-change.md)                       |
| Metadata, journal and file stores; administrator session             | [Storage](storage.md)                                   |
| Binding an operator's own S3 or PostgreSQL store; its start check    | [External stores](external-stores.md)                   |
| PostgreSQL metadata: fresh setup, marker row, round trips, move      | [Metadata store](metadata-store.md)                     |
| S3 artefact publication, marker object and credentials               | [S3 object store](object-store.md)                      |
| Results, metrics, reports, comparison and live snapshots             | [Results](results.md)                                   |
| Result summary, endpoint projection and metric tiles                 | [Result presentation](result-presentation.md)           |
| Result title, status wording and traffic headline                    | [Result frame](result-frame.md)                         |
| Recorded event milestones on a result                                | [Result milestones](result-milestones.md)               |
| Native threshold readings on results                                 | [Threshold readings](threshold-readings.md)             |
| Live history windows while a run is active                           | [Active history](active-history.md)                     |
| History counts and page ranges                                       | [History counts](history-counts.md)                     |
| Opening published artifacts in the browser                           | [Artifact preview](artifact-preview.md)                 |
| Engine id and version shown in installation status                   | [Engine metadata](engine-metadata.md)                   |
| Downloading a verified standalone export                             | [Verified export download](verified-export-download.md) |
| Recorded comparison charts, resting aggregates and hover values      | [Comparison charts](comparison-charts.md)               |
| Recording active target samples before sealed publication            | [Target recording](target-recording.md)                 |
| Standalone k6 script export                                          | [Exports](exports.md)                                   |
| Uploaded inputs and request bodies                                   | [Inputs](inputs.md)                                     |
| Input times, row/column counts, usage and delete blockers            | [Input metadata](input-metadata.md)                     |
| Public `/api/v2` rules, authorisation, history and suites            | [Public API](public-api.md)                             |
| Server-sent run events, resume, heartbeats and stream bounds         | [Run event stream](run-event-stream.md)                 |
| Suite descriptions, revision stamps, run notes and run times         | [Authoring metadata](authoring.md)                      |
| Folder summaries, suite filters, latest runs and revision run counts | [Suite listing](suite-listing.md)                       |
| Immutable revision order, predecessor links and cursor bounds        | [Revision history](revision-listing.md)                 |
| Browser scope, polling, bounds and truthful state                    | [Web UI](web-ui.md)                                     |
| Layout, keyboard, screen states and visual acceptance                | [Web layout](web-layout.md)                             |

Layout, owners and dependency edges: [architecture](../../engineering/architecture.md).
