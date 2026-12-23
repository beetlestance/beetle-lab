# Environments (local, stage, prod)

Status: approved on 23 December 2026, in progress. Nothing here is built yet.

A workspace defines its environments once. A suite lists the ones it supports and holds, for each, only what differs:
input files, included requests, load and pass rules. A completely different test stays a separate suite. Suites that
list none run exactly as today.

## Data model

| Choice                                                             | For                                                                    | Against                                       |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------- | --------------------------------------------- |
| **Chosen:** per-environment parts are stored in the suite revision | One history; a revision pins the whole test; shared fixes reach all    | Editing prod's part makes a new revision      |
| Separate per-environment records with their own versions           | Edits to one environment leave others alone; no new revision for stage | A run depends on two histories that can drift |

**Environment** (new, per workspace, at most 16): name, one address per service (at most 32), variables, secret references (provider, locator,
version; never values), required agent label, limits (maximum requests per second and duration), `confirm` and
`adminsOnly`. Either switch makes it **protected**. Each edit writes an immutable version. Environments are archived,
not deleted, because runs refer to them; retiring a workspace removes them.

**Services:** an address is stored under a service name, such as `catalog` or `search`, so one `stage` environment covers
every service of the workspace. A suite tests one service and names it once, for all its environments. A run uses the
address its environment holds for that service; if there is none, the suite is "Not ready" there and the run is refused.
Another service's address is never used instead, even when the environment holds only one. Variables, secrets, labels,
limits and protection belong to the environment and apply to all its services.

**Suite revision** gains an optional `environments` part beside `config`: the service name and the list of supported
environments. `config` stays the k6 config contract, version
1, and is the **shared setup**. The k6 schema, `/reference/k6-config.json`, engine, agent and runner protocol do not
change.

- The list names environments by id. A run takes each one's latest version, so editing an address needs no new revision.
- The revision digest covers `environments` only when present, so old digests stay valid.
- `createSuiteRevision` **keeps the current part when the field is omitted**; `null` removes it. Otherwise an older
  script saving a revision would silently drop environments.
- The revision's input manifest is every file the shared setup or any environment names, so all are pinned. The limit
  stays 64 files per suite. A run's Offer carries only what it uses.

### What an environment part can change

A closed set in its own API schema. There is no free-form patching.

| Part                      | Rule                                                                                                                                                                   |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requests`                | Required list of included request ids. A new shared request joins no environment until it is listed (the editor offers to tick it)                                     |
| File dataset, file body   | **Required for every one in use:** this environment's file, or an explicit "use the shared file". No entry stops the run. Never another environment's file             |
| Inline and range datasets | Optional replacement of the data; the id and row selection stay                                                                                                        |
| `load`                    | Optional. Replaces scenarios and selections together; otherwise shared, with excluded requests removed from selections. A scenario left with no requests stops the run |
| `passRules`               | Optional. Replaces the whole `slos` list                                                                                                                               |
| `targetSampling`          | Optional `false`, for an environment without the debug endpoint                                                                                                        |
| `recordings`              | Optional `false`, for an environment without the profiling routes. A run that asks for a recording there is refused                                                    |

Request method, path, query, headers, inline body and checks cannot differ, so a fix applies everywhere. Values that
must differ use **variables**, `{{env.name}}`, in paths, query and header values, JSON body strings and the readiness,
sampling and recording paths (not inside input files). Resolution replaces them before the compiler sees them; values cannot
contain `{` or `}`, and an unknown name stops the run. **Secrets:** the shared setup declares names, and every reference
a run uses comes from the environment, never from the suite's own, which may be a stage key.

## Resolution

One pure function in the backend, `resolve(revision, environment version) → config, input manifest, problems, digest`,
keeps the included requests, drops unused datasets and secrets, applies the environment part, sets the service's
address, variables and secret references, then checks the k6 config schema and the environment's limits. The result is a plain
version 1 config. The existing compiler validates it unchanged on the agent at admission, before any traffic ([decision
007](../../decisions.md#007-preflight-before-enqueue-semantic-validation-under-admission)); the preview cannot promise
that this will pass. Run creation, preview and export call this function. The web app, MCP server and any command line
tool are clients of the API; none resolves or authorises on its own.

**Stored with each run:** the Offer already keeps the full config it ran with, so it keeps the resolved one, and the run
records the environment id, version and name, and the service. A new read, `getRunConfig`, returns them. Result and live pages,
comparison and run export must use it instead of the revision's config. Later edits never change old runs.

## Run request and API

- `createRun` takes `environmentId` and `expectedDigest` (from the preview). If the environment changed since, it fails
  with `conflict` instead of running something unseen.
- A suite with environments and no `environmentId` is refused (422); there is no default. A suite without environments
  is unchanged and refuses one. Missing parts, a missing address, unknown variables and broken limits are 422 with a field for each
  problem.
- Replaying a `requestId` returns the first run, even if the environment has changed since. Retry copies the source
  run's config and environment version (decision 050); an archived environment refuses it, and today's role and
  confirmation rules apply.
- New operations: list, get, create, change and archive environments, and the read-only `previewRun`. `createExport`
  takes `environmentId`; the revision script is per environment.

| Action                           | Browser role                   | Token                                       |
| -------------------------------- | ------------------------------ | ------------------------------------------- |
| Read environments, preview       | Viewer and above               | Any                                         |
| Edit a suite's environment parts | Member and above               | "Can manage" (it is `createSuiteRevision`)  |
| Create, change, archive          | Owner, Admin                   | "Can manage", unprotected environments only |
| Run                              | Member and above               | Any, unprotected environments only          |
| Run a protected environment      | Member (Admin if `adminsOnly`) | Personal token with a new permission        |

"Can manage" ([decision 079](../../decisions.md#079-a-personal-token-may-carry-can-manage)) never changes a protected
environment or turns protection on or off. "Can run protected environments" is separate, off by default and granted only
in the browser. Machine identities cannot run protected environments at first. **Confirmation:** the browser asks for
the environment name, and every protected run must send `expectedDigest`. A script can copy a digest, so for automation
the consent is the permission the token's owner granted.

## Limits: what can be promised

Each iteration sends one request and redirects are off, so the load plan gives an upper bound before starting. Scenarios
that overlap in time are added.

| Executor                            | Peak requests per second                                                        |
| ----------------------------------- | ------------------------------------------------------------------------------- |
| Arrival rate and ramp-until         | The highest configured rate per `timeUnit`                                      |
| VU and iteration, with waits        | Peak VUs × `ceil(1000 ms / shortest wait)`                                      |
| VU and iteration, a request waits 0 | **No bound.** Refused where there is a rate limit; use an arrival-rate executor |

Both limits are checked before the run (duration from the plan's upper bound); nothing throttles during it. Readiness
and sampling requests are not counted. It covers one run here: not an exported script, other tools, or a run without an
environment aimed at the same address. Environments are guard rails, not access control.

## Other behaviour

- **Agent labels:** an agent must carry the workspace's, suite's and environment's labels (the last from the version
  stored with the run). A secret binding the agent lacks fails at setup, as today; the preview cannot see bindings.
- **Sizing:** the last three runs of the same suite **and environment**, else the workspace default. The
  agent-aware sizing needs the same filter.
- **One run per target:** unchanged, on the resolved scheme, host and port.
- **Machine addresses** (`host.docker.internal`, bare names) mean a different service on each agent. The editor warns
  and asks for a label.
- **Comparison:** the picker starts with the same environment. Across environments it warns and lists address, file,
  request, load and rule differences from the stored configs. Request metrics still match by id. Build on the
  agent-aware comparison.
- **History:** an environment column and filter, with "no environment"; text search is unchanged. Retention stays per
  workspace, so under a run-count rule local runs can push out prod runs; pin the ones to keep.

## Screens

- **Workspace → Environments:** name, addresses by service, label and "protected" mark; a form for the
  fields above.
- **Suite editor:** tabs "Shared, local, stage, prod". The service is chosen on Shared, from the names the environments
  use. An environment tab has included requests, one row per file (own
  or shared), and load and rules as "Same as shared" with "Change". Changed parts are marked; a tab with something
  missing says "Not ready" and names it. Request fields are edited on Shared only.
- **Start dialog:** choose the environment (none preselected when there are several). The preview shows problems,
  address, variables, secret names, files, requests, peak load, pass rules, labels and limits. Protected ones ask for
  the name.
- **Combine copies:** pick the suite to keep and its copies, and name each one's environment. Requests match by id, then
  method and path. Each real difference becomes a variable or one chosen version; files, inclusion, load and rules
  become environment parts. It writes one revision on the kept suite; the copies and their history stay.

## Storage and upgrade

- SQLite migrations with matching PostgreSQL steps and baseline, each taking the next free number: `environments`,
  `environment_versions`, `suite_revisions.environments_json`, environment id and version on runs and export jobs, and
  the token flag. Old rows get `NULL`.
- Add the new tables to workspace retirement, the PostgreSQL metadata move and cold checks.
- Upgrade and rollback are unchanged: rollback before activation restores the sealed copy, and there is no downgrade
  after it. Backups carry secret references, never values.

## Build order

Each merges alone. Check by hand with synthetic `catalog` and `search` services as "local" and "stage", on SQLite and PostgreSQL.

1. **Run a suite in an environment.** Environments, variables, secrets, labels, limits, confirmation, request and file
   parts (load and rules stay shared until 2), resolution, preview, run, retry, export, `getRunConfig` and its readers,
   sizing, screens, MCP tools and docs. Tokens cannot run protected ones yet.
   _Done:_ one suite runs in both, a suite for the other service uses its own address there, and an old suite behaves as
   before. _Check:_ upgrade with existing runs and see old
   results unchanged; remove a file choice, then a service's address, and see the run refused; edit an environment and see an old run unchanged;
   try a VU plan with no wait against a limit, and a protected run with a token.
2. **Different tests per environment.** Data, load, rule and sampling parts.
   _Done:_ one suite runs a short check in stage and a heavier one in local. _Check:_ compare each preview with what the
   run recorded and the service received.
3. **Compare and automate.** History filter, environment-aware comparison, token permission.
   _Done:_ comparisons warn across environments; a permitted token runs a protected one. _Check:_ compare local with
   stage; try each token and role in the table above.
4. **Combine copies,** using existing operations only.
   _Done:_ two copied suites become one without retyping requests. _Check:_ combine copies that differ in a path and a
   file, then run both.

## Decisions this changes

Record when the work ships ([decisions](../../decisions.md)): 036 (sizing history per environment), 077 (a second check
on protected runs), 078 (a third source of required labels) and 079 (new operations, a second token permission).

## Not in the first version

Throttling during a run, per-environment request contents, organisation-wide environments, a default
environment, schedules, protecting an address against runs that choose no environment, approval by a second person, and
protected runs by machine identities.

## Answers from the owner

1. Each service has its own address in each environment.
2. A personal token needs a separate permission to run protected environments.
3. `adminsOnly` is available beside confirmation, off by default.
