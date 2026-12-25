# Environments

One suite runs in several environments ([decision 087](../../decisions.md#087-environments)).
A suite is written once with variables such as `${CATALOG_URL}`, and each environment gives them values.

## Records

| Record            | Held by      | Changes                                                      |
| ----------------- | ------------ | ------------------------------------------------------------ |
| Environment       | Organisation | Immutable versions; archived, never deleted. At most 16 live |
| Workspace values  | Workspace    | Values and secret references, one versioned document         |
| Local values      | Person       | Values and default agent, `local` only                       |
| `environments`    | Revision     | Environments, suite values, `only`, pinned files             |
| Run's environment | Run          | Id, version, name, type and the values used with their level |

## Values

`NAME=value` lines; `#` starts a comment line. The value is everything after the first `=`, trimmed; quotes are
ordinary characters. Names match `[A-Z][A-Z0-9_]*`; 64 per level, 4096 characters each; no `{`, `}` or control
characters. A stored environment document is at most 61,440 bytes.

`${NAME}` is replaced in string values of the configuration, `$${` writes a literal `${`. A string that is only a
variable becomes a number or boolean where the k6 schema wants one; JSON body text, data rows and `jsonEquals` values
stay text. A file input named by a variable resolves to a file of that name pinned when the revision was saved.

## Save, preview and run

Saving resolves the suite in every supported environment. `config_invalid`, `no_requests`, `write_needs_only`,
`rate_limit`, `rate_unbounded` and `duration_limit` refuse the save; other problems are returned as `warnings` and
refuse the run. One save fills at most 8 MiB across its environments. Deleting an organisation that has no workspace
deletes its environments with it.

The shared setup is checked with its values still unfilled, on save and on every resolution: the k6 schema, accepting a
variable wherever a value goes, and keeping identifiers, fields and list sizes. With values still missing, what was
filled is held to the same check. A stored configuration that fails it is answered as `config_invalid`, with none of its
requests. A configuration names at most 64 secrets, and the values it uses add up to 256 KiB at most. Names, values and
references must be well-formed Unicode. A preview whose reply would not fit its contract is refused as
`config_invalid`: what a caller wrote never ends the storage worker.

A run is only accepted when its stored configuration (the plan, its inputs and every value used) can be returned again:
65,536 JSON values and 2 MiB. A saved configuration holds at most 64,000 values (`SUITE_MAXIMUM_CONFIG_VALUES`),
which leaves room for all of that; a larger save is `invalid_value`. A suite saved before this limit that is within a
few hundred values of 65,536 is refused at the start with `invalid_value`, and nothing is stored. An arrival-rate scenario with a time unit of zero is `rate_unbounded`, and the
message says so.

`POST …/runs/preview` returns the address, values with levels, secret references, files, requests, peak load, agent,
problems, `refusal` (why this caller may not start it) and `digest`. It also takes the `budget` and `recordings` of
the start, and `sizeProblems` says why that start would be refused for its size (`sizeLimits` in
`contracts/src/run-plan`, the start's own rule); only a refused heap
snapshot is a problem of its own. `snapshotRefusal` says whether one may be taken there, asked for or not: `prod`, `prod_host`
(the address is on a host that a prod environment names, which is not said) or null. `createRun` takes `environmentId` and
`expectedDigest`; a protected environment requires the digest, and a changed one is a `conflict`.
`GET …/runs/{runId}/config` returns what the run ran.

The suite script and exports take `environmentId`.

## Combining copied suites

[Decision 095](../../decisions.md#095-combining-copied-suites). `POST …/workspaces/{workspaceId}/suites/combine` takes
2 to 8 `sources`, each a `suiteId`, the `environmentId` it stands for and optionally a `revisionId` (default: current),
with distinct suites and environments. It is a read (`ws:read`, any read token), writes nothing and returns a
`proposal` (`engineId`, `configVersion`, `config`, `environments`) or null, the `sources` used with each suite's version,
at most 128 `differences` with their total, `files`, `problems` and `warnings`.

The first source is the base: its identifiers and order are kept. Requests, scenarios, pass rules and checks are
matched by identifier, then by a name only one of them has; one that could be either of two is `ambiguous`, never
guessed.

| Difference                                                        | In the proposal                            |
| ----------------------------------------------------------------- | ------------------------------------------ |
| A value where a variable may go                                   | `${NAME}`, one suite value per environment |
| A request or scenario that no variable expresses, or only in some | Its own entry, limited with `only`         |
| A non-`GET` request, when a source is for `prod`                  | `only`: the environments whose copy had it |
| Target sampling or recordings only in some copies                 | `only` on it                               |
| Anything else, such as pass rules or readiness                    | `not_combinable`, naming it and the copies |

A variable's name comes from the field (`TARGET_URL`, `RATE`) and avoids the names of organisation, workspace and
secret entries. Fields with the same name and the same values share one. Literal `${` is written `$${`.

**Proof.** The proposal is resolved for each environment with the suite's own values, and must equal that copy after
the identifier mapping, ignoring the order of lists keyed by identifier and dropping datasets and secrets no request
uses; input files compare by content. Otherwise there is a problem (`not_equal`) and no proposal. The checks a save runs
are run too. A secret is a name in the suite: each environment needs a reference equal to its copy's provider, locator
and version (`secret_missing`, `secret_differs`). Inputs that differ need an upload name of their own, or are listed in
`files` (`file_needed`).

A source with an `environments` part (`has_environments`) or an archived environment (`archived`) is refused. A suite's
required agent label is not part of its configuration and is not carried: `agent_label` warns. A person's own local
values still override the suite's in `local`.

Saving is `createSuiteRevision` on the first source with `expectedVersion` set to its `suiteVersion`, or `createSuite`
and then that. The sources are never changed. The bounds (64 requests, 64 variables per environment, a configuration of
1 MiB and 60,000 values) answer `too_large`.

## Who may do what

| Action                                    | Browser role                                  | Token                      |
| ----------------------------------------- | --------------------------------------------- | -------------------------- |
| Read environments, preview, combine       | Viewer and above                              | Read                       |
| Edit a suite's part                       | Editor and above                              | Edit suites                |
| Read and change one's own local values    | The person                                    | The person's own, with Run |
| Create, change, archive; workspace values | The organisation's Admin                      | Never for a protected one  |
| Run                                       | Executor and above (Admin where `adminsOnly`) | Unprotected only, or below |
| Retry                                     | Executor and above (Admin where `adminsOnly`) | Never                      |

`putLocalValues` is the one change a token list may make on membership of the organisation alone; it writes only the
caller's own document, for a `local` environment. `tools/check-permissions.ts` names it. A machine identity has no
local values and cannot change a protected environment.

## Protected runs by a service account

[Decision 094](../../decisions.md#094-protected-runs-by-a-service-account). `PATCH` of a service account takes
`protectedEnvironmentIds` (at most 32), in a browser session by the Owner or an installation Admin only; each one added must be a current
protected environment. The list is replaced whole, so the request also names the one it was made from
(`expectedProtectedEnvironmentIds`): left out is `invalid_value`, no longer current is `conflict`. A provider token of that account may then preview and `createRun` there, with `expectedDigest`,
its role in the workspace, `adminsOnly`, the limits, the prod-address rule and no personal agent. The storage worker checks
registration, enablement and the list in the run's transaction. When the queued run is claimed it asks again, with the
Executor role or higher in the run's workspace and the environment's current `adminsOnly`, and a lost permission cancels the run. Removing an environment from the list cancels the account's unfinished runs there; disabling
or deleting the account cancels those in protected or listed environments, and losing the Executor role there, on the
workspace or its organisation, those in that workspace. One unfinished run started by service
accounts per protected environment: another is `conflict`. Each start is audited as `run.protected_start` in the same
transaction, each list change as `service_account.environment_add` or `_remove` (deleting the account removes each
listed one), and each cancellation above once as `run.protected_cancel`, by the system, with the reason, account and
environment. Retry stays a browser operation.

Ending an environment's protection or archiving it takes it off every account's list in the same transaction, audited as
`service_account.environment_remove` for each account by whoever changed the environment. No run is cancelled by that
alone: at claim the list counts only where the environment is protected then. So a run queued before its environment
was unprotected still starts, one whose environment was protected again needs the account allowed again, and one in an
archived protected environment is cancelled.

## Checks on every run

- A target matching an address of a prod environment is refused outside a prod environment. A URL value matches scheme,
  host and port; `host:port` that host and port; a bare IPv4 address or a dotted name ending in letters the host on any
  port. Addresses come from the organisation's values, the run's workspace's and its suite's (the revision run and the
  current one), and from the target the suite composes there. Other workspaces are not read.
- Personal agents are refused for `prod`, and for `stage` without permission, at creation and at claim.
- A `local` run names an agent or a label.
- A heap snapshot is refused for `prod`, and for a target on a host those same addresses name whatever its scheme or
  port (except the agent's own machine, a host of many services), at preview, creation and retry, and a queued run that still has one is
  cancelled when it is claimed (`run.protected_cancel`). A suite without environments gives one only from a target on
  the agent's own machine ([decision 098](../../decisions.md#098-heap-snapshots-by-environment-type)).
- The plan's highest rate and longest duration are held against the environment's current limits, on a retry too.
- The filled configuration is at most 1 MiB (`config_invalid`), counted while filling, so no larger string is built.

## Secrets

[Decision 088](../../decisions.md#088-secrets-of-an-environment). Table `environment_secrets` (schema 73): environment,
level (`organization`, `workspace`, `person`), owner, name, destination, key identifier, nonce, ciphertext, version.
At most 64 per environment, level and owner; a value is 1 to 16,384 bytes without NUL. `single_line` records whether a
header can carry it. A run's use of secrets is one audit row per name.

| Route under `…/environments/{environmentId}`    | Who                                              |
| ----------------------------------------------- | ------------------------------------------------ |
| `GET secrets` (organisation or workspace scope) | Who may read the environment; own names included |
| `PUT`, `DELETE secrets/{secretName}`            | Owner, Admin; a person for a protected one       |
| `PUT`, `DELETE local-secrets/{secretName}`      | The person, `local` only                         |

A change carries `expectedVersion` (0 creates) and keeps no mutation receipt, whose digest would cover the value.
Only the backend's main thread has the key; the storage worker sees ciphertext. A resolved configuration names a
stored secret `{name, provider: "lab", locator: <row id>, version: "<n>@<destination>"}`.

Refusals at preview, run creation and retry: `secret_missing`, `secret_conflict`, `secret_destination`,
`secret_unsupported` (in a path or query, a value with a control character in a header, or no agent that can receive
it), `secret_unavailable` (unreadable, deleted
or moved). Delivery is in [remote agents](remote-agents.md#secrets). The key is `bootstrap/api.ts` →
`adapters/outbound/secrets`; a missing or unusable one is one `secrets_unavailable` log line.

## Code

`app/src/domain/environments` (rules; `combine/` for copies), `suite-combine.ts`, `app/src/adapters/outbound/sqlite/environments` and `run-environment.ts`,
`run-prod.ts`, `run-admission.ts`, `snapshot-rule.ts`, `suite-environments.ts`; PostgreSQL step 72.
