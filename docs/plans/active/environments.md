# Environments (local, stage, prod)

Status: approved on 24 December 2026, replacing the version of 23 December. Step 1 shipped in 3.11.0
([decision 087](../../decisions.md#087-environments)) and step 2 is built
([decision 089](../../decisions.md#089-a-suite-as-yaml)); step 3 is built
([decision 094](../../decisions.md#094-protected-runs-by-a-service-account)); step 4 is built
([decision 095](../../decisions.md#095-combining-copied-suites)).

A suite is written once with variables, such as `${CATALOG_URL}` and `${RATE}`. Each environment gives them values, in
`.env` form. Values are set at the organisation, and a workspace or a suite adds to them or overrides them, as CI
systems do with shared, organisation and repository values. A suite that lists no environments runs exactly as today.

## Environments

Defined once per organisation (at most 16) by an Owner or Admin: a name, a **type**, a default agent choice, limits
(maximum requests per second and duration), `adminsOnly`, values and secret references. There can be several of one type,
such as `stage-in` and `stage-us`. Each edit writes an immutable version. Environments are archived, not deleted,
because runs refer to them.

The type is fixed when the environment is created, and its rules cannot be changed by any value:

|                            | `local` | `stage`                              | `prod` |
| -------------------------- | ------- | ------------------------------------ | ------ |
| Personal agents            | Allowed | Off; an administrator can allow      | Never  |
| Confirmation before a run  | No      | Optional                             | Always |
| Personal tokens can run it | Yes     | Yes, unless it asks for confirmation | No     |
| Values per person          | Yes     | No                                   | No     |

"Protected" below means `prod`, and `stage` with confirmation on.

## Values

| Level        | Set by                      | For example                               |
| ------------ | --------------------------- | ----------------------------------------- |
| Organisation | Owner, Admin                | `CATALOG_URL`, `SEARCH_URL`               |
| Workspace    | Owner, Admin                | `TARGET_URL` for the one service it tests |
| Suite        | Member (part of a revision) | `RATE`, `DURATION`, `STORY_ID`            |
| Person       | That person, `local` only   | Their own port, their own agent           |

- The lower row wins. The preview shows each final value and the level it came from.
- Names match `[A-Z][A-Z0-9_]*`; at most 64 per level and environment, 4096 characters each. The screens and API take
  `NAME=value` lines with `#` comments.
- **Values are not secret** and the screens say so. A secret is a reference (provider, locator, version), set at the
  organisation or workspace and never overridden by a suite or a person. The suite declares the names it needs.
- Organisation and workspace values are read at run time, so changing an address needs no new revision. Suite values are
  part of the revision.

## Suite

A revision gains an optional `environments` part beside `config`:

- **The environments it supports**, each with the suite's own values (possibly none). It cannot run in any other.
- **`only`**: a request, a scenario, target sampling or recordings may be limited to some environments. Without it, they
  apply to all. A scenario left with no requests stops the run.
- **Requests that may write need a choice for prod.** In a suite that supports a `prod` environment, every request whose
  method is not `GET` must have `only`, so adding one can never reach prod unnoticed.

`${NAME}` works anywhere in `config` where a value is expected, including numbers, durations, load, pass rules, paths,
headers and JSON bodies; not in ids, in property names or inside input files. `$${` writes a literal `${`. A string that
is only a variable takes the type its field needs; a text that contains one stays text. An input file can be chosen by a
variable that holds the name of a file uploaded to the suite; all files any environment can choose are pinned by the
revision.

The k6 configuration contract, engine, agent and runner protocol do not change: they receive the resolved config.
`createSuiteRevision` keeps the current part when the field is omitted and removes it for `null`. Old digests stay valid.

**Checked on save, not at run time:** saving resolves the suite in each environment it supports and checks the k6 schema
and limits, naming the environment and field of each problem. A name that has no value yet is a warning on save (a
person's own local value may supply it) and refuses the run.

## Resolution

One pure function in the backend, `resolve(revision, environment version, values by level) → config, input manifest,
problems, digest`, used by save, preview, run and export. The web app, MCP server and command line tools call the API;
none resolves or authorises on its own. The compiler still validates the result on the agent before any traffic
([decision 007](../../decisions.md#007-preflight-before-enqueue-semantic-validation-under-admission)).

- Nothing falls back silently. A missing value, file or secret stops the run and is named.
- **A prod address is refused elsewhere.** A run whose resolved target has the same scheme, host and port as an address in
  a `prod` environment (its organisation or workspace values, or this suite's) must be a run in a `prod` environment.
  This includes runs without an environment. It compares addresses as written; another DNS name for the same service is
  not recognised. A value without a scheme protects too: `host:port`, or a bare IPv4 address or dotted name ending in
  letters on every port.
- The run stores the resolved config, the environment's id, version, name and type, and the values used with their
  level. Everything that shows a finished run reads this, never the revision. Personal values are therefore visible to
  readers of the workspace, and the screen says so.

## Agents

The environment holds the default choice (any shared agent, a label, or one agent), shown when a run starts and
changeable for that run. The workspace's required label still applies. The rules for the type hold when the run is
created and again when it is claimed. In `local`, a person's own default comes first, and a run must name an agent or a
label: `host.docker.internal` means whichever machine the agent is on.

## Run request and API

- `createRun` takes `environmentId` and `expectedDigest` from the preview; if anything changed since, it fails with
  `conflict`. A suite with environments and no `environmentId` is refused; there is no default.
- Replaying a `requestId` returns the first run. **Retry** copies the stored config (decision 050), except in `local`,
  where it resolves again with the values and agent of the person retrying. Today's role, type and confirmation rules
  apply, and an archived environment refuses it.
- New operations: list, get, create, change and archive environments; get and set workspace values and one's own local
  values; `previewRun`; `getRunConfig`. The suite script and export are per environment.

| Action                                    | Browser role                   | Token                                           |
| ----------------------------------------- | ------------------------------ | ----------------------------------------------- |
| Read environments and values, preview     | Viewer and above               | Any                                             |
| Edit a suite's part                       | Member and above               | "Edit suites"                                   |
| Change one's own local values             | The person                     | The person's own token                          |
| Create, change, archive; workspace values | Owner, Admin                   | "Can manage", never for a protected environment |
| Run                                       | Member and above               | Any, unprotected only                           |
| Run a protected environment               | Member (Admin if `adminsOnly`) | An allowed service account only                 |

A registered service account runs a protected environment once an Owner or Admin, in the browser, chose that
environment for it ([decision 094](../../decisions.md#094-protected-runs-by-a-service-account)). There is no personal
token permission for it, and a run is never refused because of who saved the revision. In the browser, confirming means
typing the environment's name.

## Limits

Each iteration sends one request and redirects are off, so the load plan gives an upper bound before the start.
Scenarios that overlap in time are added.

| Executor                            | Peak requests per second                                                        |
| ----------------------------------- | ------------------------------------------------------------------------------- |
| Arrival rate and ramp-until         | The highest configured rate per `timeUnit`                                      |
| VU and iteration, with waits        | Peak VUs × `ceil(1000 ms / shortest wait)`                                      |
| VU and iteration, a request waits 0 | **No bound.** Refused where there is a rate limit; use an arrival-rate executor |

Nothing throttles during the run. An exported script and other tools are not covered: environments are guard rails, not
access control.

## Other behaviour

- **Sizing** uses the last three runs of the same suite and environment, else the workspace default.
- **Comparison** starts with the same environment, warns across environments and lists the values, requests, load and
  rules that differ.
- **History** names each run's environment and filters by it. Retention stays per workspace.

## Screens

- **Organisation → Environments:** name, type, default agent, limits, values and secrets.
- **Workspace → Environments:** the same list with this workspace's values, each marked inherited or overridden.
- **My local values:** in the person's settings and from the start dialog.
- **Suite editor:** one tab per supported environment with its values as `.env` text, the inherited ones beside it, and
  what is missing. `only` is a set of ticks on a request or scenario.
- **Start dialog:** choose the environment (none preselected when there are several) and see the address, values with
  their level, requests, peak load, duration, pass rules and agent. Protected ones ask for the name.

## Build order

Each merges alone. Check by hand with synthetic `catalog` and `search` services as local and stage, on SQLite and
PostgreSQL.

1. **Run a suite in an environment.** Everything above except the parts named below. Personal tokens cannot run
   protected environments yet.
2. **YAML.** Write and edit a suite as YAML, with `only` beside each request. JSON stays the API's format.
3. **Compare and automate.** History filter, comparison across environments, protected runs by service accounts.
4. **Combine copies.** Turn copied suites into one with environments; each difference becomes a variable or `only`, and
   what neither expresses is reported. The copies stay.

## Decisions this changes

Record when the work ships ([decisions](../../decisions.md)): 036 (sizing history), 050 (retry in `local`), 077 (a second
check on protected runs), 079 (new operations) and 083 (where personal agents may run).

## Not in the first version

Throttling during a run, environments defined by a workspace or suite, recognising a prod service behind another name,
a default environment, schedules, approval by a second person, and protected runs by personal tokens.
