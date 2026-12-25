Beetle Lab follows [semantic versioning](https://semver.org/). Each release on GitHub
carries its section of this file, followed by the pull requests merged since the
previous release.

## 3.23.3 — 2026-12-26

### Upgrading from 3.23.2

- The metadata schema does not change. Agents need the same release to take runs, as before.

### Fixed

- A tab left open could turn blank on the next click. After a release replaced the app's files, or the sign-in in front
  of Beetle Lab ended, the next page's code could not load, and nothing caught it. The tab now reloads itself once and
  opens the page. It does not do so while a draft is open or Beetle Lab cannot be reached: it says what happened and
  offers Reload.
- An error inside one page no longer blanks the whole app.
- The web server answered a request for a removed app file with the app's page. It now answers "not found", and
  browsers ask for the page again each time, so they never open an old one.

## 3.23.2 — 2026-12-25

### Upgrading from 3.23.1

- The metadata schema does not change. Upgrade the backend: that alone ends the reconnecting. Agents need the same
  release to take runs, as before.

### Fixed

- An idle remote agent opened a few new connections to the backend every second, one for each capability read, each
  with a TLS handshake and a signed hello. Those reads, and the reads of a running attempt's state, now share one
  connection. An idle agent opens about four a minute.
- An idle agent no longer risks showing as offline for a moment while its spare connections are replaced.

### Changed

- The web server container has 128 MiB of memory, from 64 MiB.

## 3.23.1 — 2026-12-25

### Upgrading from 3.23.0

- The metadata schema does not change.

### Fixed

- After many agents reconnected at once, some kept fewer than four spare connections until an old one was replaced.
- The web server refused a request whose long URL, cookies and bearer token together needed more than two 8 KiB buffers.
  It now takes three.

## 3.23.0 — 2026-12-25

### Upgrading from 3.22.1

- The metadata schema does not change. Agents on a `host:port` need no change.

### Added

- Remote agents can reach the backend on its web address: set `BEETLE_AGENT_LINK_URL=https://<your host>/agent`. One
  path serves all agents, no agent port is needed, and the link inside stays encrypted from agent to backend. To move
  an agent, change `BEETLE_BACKEND` on its host and run `docker compose -f compose.agent.yml up -d`; it does not join
  again.

### Changed

- The backend holds up to 192 unproven agent connections, 128 from one address (before: 128 and 16). Agents dial two
  connections at a time and wait a randomised time before they reconnect.

## 3.22.1 — 2026-12-25

### Upgrading from 3.22.0

- The metadata schema does not change.

### Fixed

- An Editor could preview the deletion of runs through the API, which only an Admin can apply, and so hold every cleanup
  batch of the organisation for 15 minutes. The preview now needs an Admin of the organisation too.
- A server clock that jumped ahead could make the whole audit list old enough to remove. Age now counts from the last
  entry written when the clock is past it.
- **Settings > Users** names the organizations a person has a role in, with the role, instead of counting them.
  `listAccessUsers` returns the first three as `organizations`.
- The help text of the Editor role no longer says that it deletes runs; an organisation's Admin does.

## 3.22.0 — 2026-12-25

### Upgrading from 3.21.0

- The metadata schema changes to 76. Let every run and export finish, or cancel them, before you upgrade.
- **Member** is now **Editor**, with everything Member had.
- **Default role for new users** is gone. If it was Viewer, everyone who has signed in so far, but the Owner and Admins, becomes Viewer of
  every organisation there is, so nobody sees less. People who sign in later, and organisations made later, start
  without access.
- **Audit entries older than 7 days are removed**, starting about a minute after the upgraded backend starts. To keep
  them longer, first save the ones you need; then raise **Keep audit entries for** under **Settings > Run limits**.
- For scripts: `getAccessMe` gives `organizations` in place of `defaultRole`, `getAccessSettings` and
  `patchAccessSettings` are gone, and a workspace role is `viewer`, `executor` or `editor`.

### Added

- Roles on a whole organisation: Viewer, Executor, Editor and Admin. They hold in every workspace of it, later ones too.
  A role on a single workspace can add to it.
- **Executor**: starts, cancels, repeats and exports runs, and changes nothing else.
- **Admin of an organisation**: manages its members, workspaces, environments, secrets, settings and retention, and
  nothing outside it. Only the Owner or an installation Admin gives that role.
- A **Members** page for each organisation: who is in it, their role, their workspaces and when they were last seen. An
  Admin adds someone by the email they sign in with.
- **Settings > Users** shows who has no access yet, and gives a role on an organisation from there.
- **Keep audit entries for**, an installation setting of 7 to 3650 days, 7 unless you change it. Only the Owner or an
  installation Admin changes it, in the browser; a token cannot. The Audit page says how long entries are kept.

### Changed

- The Access tab of a workspace is for the organisation's Admins too, and shows the roles that come from the organisation.
- Of the 8 cleanup batches Beetle Lab keeps at once, the people of one organisation can hold at most 4, so others can
  still clean up. The refusal says what to do.
- A service account can have a role on an organisation. For a protected run Executor is enough.

### Fixed

- **Start run** no longer offers a heap snapshot that the start would refuse because the address belongs to a prod
  environment; it says why. `previewRun` returns `snapshotRefusal`: `prod`, `prod_host` or null.
- A service account no longer gets a protected environment back by itself. When an environment stops being protected or
  is archived, every service account loses its permission for it, with an audit entry, and protecting it again needs a
  new tick under **Protected runs**. The upgrade removes permissions left over from environments that are unprotected or
  archived now.

## 3.21.0 — 2026-12-25

### Upgrading from 3.20.0

- The metadata schema does not change.
- A Member, or a token of one, can no longer download a heap snapshot whose environment is marked **admins only**.

### Added

- Every heap snapshot download is written to the audit list (`run.snapshot_download`) before the file is sent: who, with
  which token, from which run and environment. One that cannot be recorded is refused, so a restored backup gives no
  snapshots.

### Changed

- Only an Owner or Admin can download a heap snapshot from an environment that is admins only now, or was when the run
  was started. The run page says so instead of offering the download.

## 3.20.0 — 2026-12-25

### Upgrading from 3.19.0

- The metadata schema does not change. Update the agents too: an older agent keeps no copy of the endpoint chart.

### Changed

- A run in a local or stage environment may take a heap snapshot from any target. A run in a prod environment never
  takes one, also when its target is on the agent's own machine, which was allowed before. Neither does a run on a host that a prod
  environment names. A suite without environments
  keeps the earlier rule: only a target on the agent's own machine.

### Fixed

- The endpoint chart and table cover the whole run also when its per-second history was cut because its space was full.
  The engine keeps a small copy of them with such a result. Runs made before this version, and runs on an older agent,
  still show the recorded part and say where it ends.

## 3.19.0 — 2026-12-25

### Upgrading from 3.18.0

- The metadata schema changes to 75. Let every run and export finish, or cancel them, before you upgrade.
- A script that changes which protected environments a service account may run must also send
  `expectedProtectedEnvironmentIds`, the list it last read.

### Added

- **Delete** on a suite's page removes one suite and its revisions, after you type its name. A suite that still has
  runs or script exports is refused, so no result loses what it was made from. Input files stay. Access tokens cannot
  delete a suite.
- The audit list says why Lab cancelled a protected run whose service account lost its permission
  (`run.protected_cancel`), and names each protected environment an account had when it is deleted.

### Fixed

- The backend starts faster. It prepared the checks of every API operation at once, the longest single pause of a
  start, and answered nothing meanwhile; each is now prepared when it is first used.
- Saving **Protected runs** from a window opened before somebody else changed the list no longer brings a removed
  environment back. It says that the list changed.

## 3.18.0 — 2026-12-25

### Upgrading from 3.17.0

- Nothing to do beyond the usual: let every run and export finish, or cancel them, then use the new release's
  `docker-compose.yml`. The metadata schema does not change and there is no new setting.

### Added

- Copies of a suite kept one per environment can be combined into one suite with environments. Tick them in the suite
  list, or use `POST …/suites/combine` or the MCP `combine_suites` tool. It shows what becomes a variable or `only` and
  what cannot be combined, and offers a result only when every environment resolves to its copy. The copies and their
  runs stay. See [Combine copied suites](site/src/content/docs/guides/combine-suites.md).

## 3.17.0 — 2026-12-25

### Upgrading from 3.16.0

- The metadata schema changes to 74. Let every run and export finish, or cancel them, before you upgrade.
- No service account may run a protected environment until an Owner or Admin chooses one for it.

### Added

- A service account of your identity provider can run a protected environment from CI once an Owner or Admin allows it
  under **Settings > Service accounts > Protected runs**. Personal tokens and MCP sign-in connections still cannot. One
  run started by service accounts is unfinished per environment at a time, and each is written to the audit list. See
  [Run a protected environment from CI](site/src/content/docs/guides/run-from-ci.md). Anyone who can edit suites, AI
  agents with an edit token included, decides what such a pipeline sends; the environment's limits cap it.
- Run history names each run's environment and filters by it, in the page, the API (`environmentId`) and the MCP
  `list_runs` tool.
- Comparing runs made in different environments says so and lists the values, secret names, requests, load and rules
  that differ, as each run stored them.

## 3.16.0 — 2026-12-25

### Upgrading from 3.15.1

What you must do:

- Let every run and export finish, or cancel them, then use the new release's `docker-compose.yml`. The metadata schema
  does not change and there is no new setting. Coming from an older release, follow the steps for 3.15.0 too.
- Update the server first, then remote agents. An older server cannot show the chart history of a run from an updated
  agent, and going back to an older release leaves the runs made since without their charts.
- If you read `metric-windows.ndjson` files yourself, expect the new format below.

What is new: compressed chart history, and a live page that says when a target is cooling down.

### Changed

- A run's chart history is stored gzipped, so a much longer part of a long test over many endpoints has its chart: a
  30-minute test of 20 endpoints at 100 requests a second is expected to keep all of it. Earlier runs are read as before.
- The downloaded `metric-windows.ndjson` of a new run is no longer plain text: after the header line, each second is its
  length on a line, then that many bytes of gzip. It can no longer be opened in the artifact viewer.

### Fixed

- While a target cools down after the load, the live page says **Load finished: cooling down** and the workspace
  overview keeps the last figures, instead of showing a reconnect or unknown figures. This also covers runs with no
  fixed length, loads that stopped early and a page opened during the cooldown. The live metrics read answers with the
  last verified frame, marked `loadEnded`, instead of 503. A remote agent needs this release for it.

## 3.15.1 — 2026-12-25

### Upgrading from 3.15.0

What you must do: let every run and export finish, or cancel them, then use the new release's `docker-compose.yml`. The
metadata schema does not change and there is no new setting. Remote agents of 3.15.0 keep working.

### Fixed

- About 40 requests at the same moment could fill the metadata store's queue. Some requests then got a 503, and the
  backend could stop and start again, because its own background work was refused too. Requests now leave places
  free for that work and wait in turn, for at most 3 s each.

## 3.15.0 — 2026-12-25

### Upgrading from 3.14.0

What you must do:

- Let every run and export finish, or cancel them, then use the new release's `docker-compose.yml`. The metadata schema
  does not change and there is no new setting. Coming from an older release, follow the steps for 3.14.0 too.
- Update the server first, then remote agents. An agent that is not updated keeps working; its runs show the first six
  requests live.

What is new: one chart with a line for every endpoint, during a run and in its result.

### Added

- One chart with a line for every endpoint, and a sortable table, on the live run page and in the result: p50, p95,
  p99, requests a second or failures over time. Before, only the first six requests were followed during a run, and
  the recorded chart had run totals only
  ([guide](https://www.beetlestance.com/lab/docs/concepts/results/#endpoints)).
- `GET …/runs/{runId}/attempts/{attemptId}/metrics/endpoint-chart` returns the same figures for a recorded run.
- A run whose chart history filled up before the end shows the recorded part, marks where it ends and keeps a
  table of the whole run below.
- A live frame and the live history now carry every endpoint's figures. A remote agent from an earlier release keeps
  working; its runs show the first six requests until it is updated.

### Fixed

- The live page no longer shows a run as reconnecting when its load ends early in the drain and the target is cooling
  down. Where the page cannot tell that the load has ended, it now says that the quiet may be the cooldown.
- Settings calls the run time of each level **Default run time**, not **Longest run allowed**, and says what the longest
  run is.
- Many reads of suites, run results and exports at the same moment now wait in turn for their place instead of
  answering 503. Up to 48 wait, for at most 3 s each.

## 3.14.0 — 2026-12-25

### Upgrading from 3.13.0

What you must do:

- Let every run and export finish, or cancel them, then use the new release's `docker-compose.yml`. The metadata schema
  does not change. Coming from an older release, follow the steps for 3.13.0 too.
- To allow 30-minute loads on an existing installation, set `BEETLE_MAX_RUN_TIME=35m` in `.env` before you start it.
  Without it the installation keeps its present limit. New installations need no setting.
- Update the server first, then remote agents. An agent that is not updated keeps working, but takes no run longer than
  its own limit.
- Turn on **Allow personal agents** in each new workspace that needs them. Existing workspaces keep their setting.
- If you read `numeric-final` files yourself, expect `history.keptMs` when a run's chart history was cut.

What is new: 30-minute load tests, and a full chart history no longer stops a run.

### Added

- The start dialog says before you press start that a run cannot start as planned because of its size, in the words the
  server would use. `POST …/runs/preview` and the `preview_run` tool take the `budget` and `recordings` you will start
  with and answer the same in `sizeProblems`.

### Changed

- **Allow personal agents** is off in a new workspace. An Owner or Admin turns it on in the workspace's settings or
  through the API. Existing workspaces keep their setting.
- A long, fast run is given memory for what k6 keeps until its end summary, about 400 bytes for each request the
  plan sends.
- A run no longer stops when its per-second chart history fills its space. It runs to the end with exact totals,
  thresholds and pass/fail, and says at which minute the history ends. A start is no longer refused for the size of its
  chart history; the start dialog says beforehand about which minute it is expected to fill.
- Runs may take up to 35 minutes, which allows a 30-minute load. A run that names no time gets 5, or longer when its load
  plan needs it. An existing installation keeps its limits until you set `BEETLE_MAX_RUN_TIME=35m` and start it again;
  update remote agents so that they take longer runs.
- A sampled target of a long run is read less often, when the plan would fill its 256 samples early, so that they
  cover the whole run.
- The live run page no longer gives up on its recorded chart history when the server is busy for a moment, such as
  with a second viewer or while the page's other large reads are running. It waits and asks again for a few seconds.

### Fixed

- The offline capacity commands also work when the service containers have been removed, not only stopped.
- A change whose audit record cannot be written now leaves an `audit_write_failed` line in the backend log, with the
  operation and an error code. Repeats are counted, not written one by one.
- Sizes in the app use the same units as your limits and the server's messages: 512,000,000 bytes reads 512 MB, not
  488.3 MB, and a binary limit reads 512 MiB.
- Reading a suite, its revisions, a run's result, configuration, events or files, or the list of exports no longer
  answers `503` at once while two other large reads are in progress. The request waits for its turn, for at most
  1.55 seconds.
- A failure to index history summaries now reaches the backend's log.
- A run queued because running runs hold the output pool now says so, with what it needs and what is free, on the run
  page and in the MCP run tools.
- A long run reserves less output: its chart history now takes what the compiled script leaves, not a quarter of the
  output limit. A 30-minute run of a few requests reserves about 50 MB instead of 160 MB.

## 3.13.0 — 2026-12-24

### Upgrading from 3.12.1

What you must do:

- Let every run and export finish, or cancel them, then use the new release's `docker-compose.yml`. The metadata schema
  does not change. Coming from an older release, follow the steps for 3.12.0 too.
- Expect a run that names no limits to get different ones, and a plan that cannot finish, or keep its chart history,
  within your ceilings to be refused before it starts. The refusal says what is needed and allowed.
- Remote agents of 3.12 keep working; update them when convenient.

What is new: run limits sized from the load plan, and a whole suite as YAML.

### Added

- Run limits are sized from the load plan when the request names none: CPU, memory, time and chart-history space. A
  plan that cannot finish, or keep its history, within the ceilings is refused before it starts, and the run says where
  each limit came from. A refusal for chart history or output space starts anyway when an output limit is named.
- The agent logs why a run is waiting for admission each time the reason changes.
- Read and edit a whole suite as YAML in the editor, with its environments and `only` beside each request. Copy or
  download it, keep it in Git and paste it back
  ([guide](https://www.beetlestance.com/lab/docs/guides/environments/#write-it-as-yaml)). Comments are not saved.
- A save refused for an environment now lists each problem with a link to its place.

### Changed

- A run stopped by its output limit says when per-second chart history filled its share, how large that share was and,
  where the run's size was checked before it started, what limit was expected to be needed. The run result API has
  the same in `outputFilled`.

### Fixed

- A header, query value or body may hold single braces, such as `{a}` or a `${NAME}` written as `$${NAME}`, beside a
  `{{…}}` template too. A run of such a header or query no longer fails while it is set up.
- A suite's environment tab no longer says a secret is missing when a stored secret of that name exists, and says when
  it cannot tell.
- A write request with no environment chosen is reported once in a refused save, not once more for each prod
  environment.
- A request path that is only a `${NAME}` is checked like any other path, so a save and a start name the field.
- A save or start refused because a field such as `secrets` is left out says that it is missing, not that it is not
  valid.

## 3.12.1 — 2026-12-24

### Upgrading from 3.12.0

What you must do:

- Let every run and export finish, or cancel them, then use the new release's `docker-compose.yml`. The metadata schema
  does not change. Coming from an older release, follow the steps for 3.12.0 too.
- Remote agents of 3.12.0 keep working; update them when convenient.

### Fixed

- The suite editor can save suites with secrets or datasets. The page's security policy stopped the editor's own check
  from running, so it said that each secret or dataset was not valid. Saving through the API was not affected.

## 3.12.0 — 2026-12-24

### Upgrading from 3.11.0

What you must do:

- Move `{{secret.NAME}}` out of paths, queries and readiness paths into a header or a body. A saved suite that still has
  one opens, and cannot start. This holds for secret bindings in an agent's own configuration too. The secret provider
  name `lab` is reserved.
- Let every run and export finish, or cancel them, queued runs included: the upgrade refuses while one is left.
- Use the new release's `docker-compose.yml` and follow
  [Upgrade an installation](https://www.beetlestance.com/lab/docs/guides/upgrade/). Carry your own edits into the new
  file. The metadata schema changes to 73.
- Update every remote agent to 3.12.0 with the new `compose.agent.yml` before it runs a suite with stored secrets. Other
  suites keep running on a 3.11.0 agent.

What is new: secrets for environments, exports of large suites, and storage that stops only for a real storage failure.

### Secrets

- Give an environment tokens and passwords that are encrypted, never shown again and sent only to the one address you
  name. Suites use them as `{{secret.NAME}}` in headers and bodies
  ([guide](https://www.beetlestance.com/lab/docs/guides/environments/#secrets)). Owners and Admins set them for an
  organisation or a workspace; a person can set their own for local environments.
- Back up the secrets key apart from the database. Without it only secrets stop working, and they must be entered again.
- Secrets need a Docker agent of this release. Task runner, ECS and Kubernetes runs cannot use them yet.
- A stored secret with a line break or another control character can be used in a body, not in a header.

### Fixed

- A suite page no longer gets an occasional `503 Storage unavailable` for the suite's required agent label while other
  large reads are in progress; the request waits for its turn.
- The backend log writes `agent_item_refused` once for an item and reason, then at most every 10 minutes, with
  `repeats` counting the lines left out. A new reason is written at once.
- Storage stops only for a real storage failure (the database, the disk or a connection). Any other unexpected error
  fails its own request as an internal error, its changes rolled back, and storage goes on.
- The server logs `reply_refused` (operation, code and the size bound, never content) when a reply is too large to return.
- Saving a suite over a size limit answers with a clear message instead of a server error. A suite configuration now
  holds at most 64,000 JSON values; a saved suite above that still reads, but cannot be saved again without trimming.
- Exporting a large suite works: the default limit on a script is now all that the run output budget allows (64 MiB at
  most) instead of 1 MiB. Text and CSV files too large to fit in one script are refused at the start, with the limit
  named, and a script that grows past its limit while it is written fails with `output_limit`. The dialog says what to
  do for that and for running out of memory, which an export now reports as `memory_limit`. Scripts over 4 MiB, which
  never exported before, now do.

## 3.11.0 — 2026-12-24

### Upgrading from 3.10.0

What you must do:

- Upgrade soon if people you do not fully trust can edit suites: this release fixes ways a very large suite could make
  storage unavailable until a restart.
- Let every run and export finish, or cancel them, queued runs included: the upgrade refuses while one is left. A run
  stuck in `finalizing` because of a damaged result file is the exception; it ends after the upgrade.
- Use the new release's `docker-compose.yml` and follow
  [Upgrade an installation](https://www.beetlestance.com/lab/docs/guides/upgrade/). Carry your own edits into the new
  file. The metadata schema changes to 72.
- Update every remote agent to 3.11.0 with the new `compose.agent.yml`. An older one keeps a run whose file is gone or
  resized in `finalizing`, which also blocks later upgrades.

What is new: environments, recordings from Go services, and runs that end instead of waiting for ever on a damaged file.

### Environments

- Define `local`, `stage` and `prod` once for an organisation and run one suite in each, with
  [variables filled from their values](https://www.beetlestance.com/lab/docs/guides/environments/). A workspace or a
  suite can override a value, and each person can have their own for local environments.
- Starting a run shows every value and where it came from. A prod run is always confirmed by a signed-in person and never
  uses a personal agent. Known production addresses are refused outside a prod environment.
- Suites without environments behave as before, apart from that address check. Access tokens cannot run protected
  environments yet.

### Recordings

- CPU and memory recordings work with a Go service too: the same
  [start and stop routes](https://www.beetlestance.com/lab/docs/guides/go-profiles/) return pprof files, which Beetle Lab
  recognises by itself. Totals agree with `go tool pprof`; a Go memory profile counts all the heap in use when the
  recording ends. Heap snapshots remain Node.js only.
- The guide gives measured [heap snapshot costs](https://www.beetlestance.com/lab/docs/guides/heap-snapshots/): taking one
  can pause a service for many seconds and need many times its heap in extra memory.

### Fixed

- A request whose answer would be too large is refused by itself, as `answer_too_large`, and no longer affects storage.
- A run whose copied result file does not match its checksum no longer stays `finalizing` for ever. The file is copied
  again, three times in all; if it still does not match, the run ends `errored` as incomplete, the other files are
  published and the damaged one is named on the run's page. The same ends a run whose file is gone or has another size on
  the agent.
- A slow download of a run's `metric-windows` file no longer makes that run's charts fail until the download ends
  (up to 10 minutes for a large file), or holds up other runs' charts behind it.

### Known limits

- A very large suite, of about 20,000 values or more, can run but its script export fails.
- `setup` cannot give an agent a secret's value yet, so a run that uses a secret reference does not work on an
  installation it made. This is not new. Do not put a secret in an ordinary value: those are shown.

## 3.10.0 — 2026-12-23

### Upgrading from 3.9.0

What you must do:

- Let every run and export finish, or cancel them, queued runs included: the upgrade refuses while one is left.
- Use the new release's `docker-compose.yml` and follow
  [Upgrade an installation](https://www.beetlestance.com/lab/docs/guides/upgrade/). Carry your own edits into the new
  file.
- Update every remote agent to 3.10.0 with the new `compose.agent.yml`. Until then it gets no runs, and runs that only it
  may take stay queued.

What is new: CPU profiles, memory profiles and heap snapshots recorded with a run, flame graphs, and an installation that
rides out a short disk or database pause instead of restarting.

### Recordings

- A run can record a CPU profile and the memory held by function from a Node.js service that offers
  [start and stop routes](https://www.beetlestance.com/lab/docs/guides/profiles/). The result lists the top functions,
  shows a flame graph and offers the files. Recordings are chosen per run, are off unless chosen, and add their size
  limits to the run's output limit.
- A run can also take a heap snapshot of a service on the agent's own machine, after the load. It is off unless chosen,
  stored gzipped up to 32 MiB and kept as long as the run. Downloading it needs permission to run tests. It can hold
  passwords, tokens or user data.
- A comparison warns when its runs recorded different profiles.

### Reliability

- A disk or PostgreSQL that stops answering for up to about 25 s no longer restarts the backend or the agent: they wait
  30 s for their databases instead of 5 s, and PostgreSQL statements may take 25 s instead of 4 s. An engine waits longer
  for the agent to store its results, so a run that ends during such a pause keeps them. A hung database worker is now
  restarted after 30 s.
- A large run file is no longer cut off 30 seconds into its download. A file over 4 MiB has time to match its size at
  128 KiB a second or faster, up to 10 minutes, one such download at a time. It no longer takes one of the two places
  that run output is stored through.

### API and MCP

- Suites take `recordings`, including `recordings.heapSnapshotPath`. `createRun` takes `recordings`, including
  `recordings.heapSnapshot`. New `getRunProfiles`. A refusal for output space reports `outputRoom`.
- A profile summary has `flame`. A comparison run has `environment.recordings` and may warn `different_recordings`.
- MCP: `start_run` takes `recordings`, new `get_run_profiles`.

## 3.9.0 — 2026-12-23

### Upgrading from 3.8.0

What you must do:

- Let every run and export finish, or cancel them: the upgrade refuses while one is in progress.
- With metadata in your own PostgreSQL, back the database up first. The upgrade moves the metadata schema to 70.
- Use the new release's `docker-compose.yml` and follow
  [Upgrade an installation](https://www.beetlestance.com/lab/docs/guides/upgrade/). Carry your own edits into the new
  file.
- Update every remote agent to 3.9.0 with the new `compose.agent.yml`. Until then it gets no runs, and runs that only it
  may take stay queued.
- If you rely on workspace labels to control where tests run, turn **Allow personal agents** off in those workspaces. It
  is on by default, and a personal agent does not need the workspace's required label.
- For browser sign-in from MCP clients, your own reverse proxy must forward `/oauth/` and `/.well-known/oauth-*`. Set
  `BEETLE_MCP_ORIGIN` if programs use another address than people do.

What is new: choose the agent when starting a run, personal agents, separate token permissions, browser sign-in for MCP,
and runs that finish sooner.

What behaves differently:

- A suite's required label is only the default for its runs: whoever starts a run can choose another agent.
- Targets on the agent's own machine, such as `localhost` or `host.docker.internal`, are one run at a time per agent
  rather than per installation.
- **Can manage** on tokens is replaced by separate permissions. Existing tokens keep what they had, but none may manage
  agents: create a new token for that.

### Agents and runs

- **Run on**: whoever starts a run chooses any shared agent, a label or one agent (app, `createRun.runOn`, MCP
  `start_run`, new `list_run_agents`). A workspace's required label still applies to every run on a shared agent.
- Personal agents: add your own machine under **My agents** (no Manage agents right needed); only your runs that name it
  go to it. Workspaces have a new **Allow personal agents** setting.
- Agent changes, personal ones included, are recorded in the audit log.
- API: agent records have `owner`.
- A run finishes sooner. After the test ends, the backend now takes the result files from the agent as compressed
  bundles of up to 4 MiB instead of 64 KiB at a time, stores two files at once, and checks its file directories far
  less often.

### Tokens and MCP

- Token permissions are Read, Run tests, Edit suites, Change settings and Manage agents. A refusal names the missing
  permission.
- API: `createAccessToken` takes `permissions`; `canManage` still works without it. Token records and `getAccessMe`
  list the permissions. `canManage` and `tokenCanManage` now mean "may do more than read and run tests". Token records
  have `kind` (`token` or `connection`).
- MCP: tools are offered by permission, with new `list_agents`, `update_agent` and `revoke_agent`.
- MCP: sign in through the browser. Add only the URL, sign in, pick permissions and you are connected, with no token
  file. Connections are listed and revoked under **My tokens**.

### Fixes and docs

- Fixed: with OIDC, an issuer URL without a path (`https://id.example.com`) never gave the configured owner email the
  Owner role. Sign in again after upgrading to claim it.
- Fixed: an upgrade of an installation with network access on a loopback origin failed its health check and was rolled
  back.
- Docs and agent skill: how to [build a test from real traffic](https://www.beetlestance.com/lab/docs/guides/real-traffic/)
  and how to [add a stats endpoint](https://www.beetlestance.com/lab/docs/guides/service-health/) to your service.

## 3.8.0 — 2026-12-23

### Upgrading from 3.7.0

What you must do:

- Let every run and export finish, or cancel them: the upgrade refuses while one is in progress.
- With metadata in your own PostgreSQL, back the database up first. The upgrade changes the metadata database.
- Use the new release's `docker-compose.yml` and follow
  [Upgrade an installation](https://www.beetlestance.com/lab/docs/guides/upgrade/). Carry your own edits into the new
  file. If you wrote your own Compose file, you can drop the `engine-image` and `export-image` containers and setup's
  `depends_on` for them.
- With a private registry, run `docker compose pull` first: setup does not use your `docker login`.

What is new: comparisons say where each run ran. Remote agents, an MCP server and the **Can manage** permission for
tokens change nothing until you use them (existing tokens do not get the permission).

What behaves differently:

- Lowering CPU, memory or a per-run limit can cancel queued runs and exports (see below).
- More than 32 MiB of input files in one run is refused when the suite is saved or the run is started.
- A data file with more than 10,000 rows or 64 columns, or data files with more than 250,000 cells in one suite, are
  refused when the suite is saved or the run is started. Such runs already failed, as `setup_failed`.
- A suite that cannot be turned into a k6 script ends the run as `setup_failed`, not `artifact_incomplete`.
- A run whose engine image was removed from the Docker host waits instead of failing.
- Setup downloads images that the Docker host does not have.
- A start that asks for more CPU or memory than any agent that may run the suite can hold is refused.
- Fixed: on PostgreSQL, 3.7.0's run history page failed with "Internal error".

### Runs fit the agents that may run them

- A size Beetle picks (an isolated run, from the suite's history, or the run default) is never more than the largest
  agent that may run the suite can hold, going by its labels and each agent's last known capacity, offline agents
  included. Until a matching agent has reported its capacity, sizing is as before.
- **A start that asks for more CPU or memory than any such agent can hold is refused** (422 `invalid_value`, with
  `largestRun`), where it used to queue for good. This covers **Run again** too.
- A queued run that no matching agent can hold, for example after a label or agent change, says so on its page, in
  `getRunQueue` (`agents_too_small`, with `agentSize`) and in the MCP `get_run`. It is not cancelled.
- Metadata migration 067.

### Remote agents: run tests from other hosts (decision 078)

- **One backend can drive several agents.** A remote agent is another Docker host that dials the backend over TLS 1.3
  and needs no inbound port. Add it under Settings, Agents with a single-use join token, then start it with
  `compose.agent.yml`. The bundled agent and a single-host installation work as before.
- Turn it on with `compose.agents.yml` and `BEETLE_AGENT_LINK_URL`. Releases now also carry `compose.agent.yml` and
  `compose.agents.yml`.
- The host must run the backend's release but can have another processor or Docker image store, for example an Apple
  Silicon Mac with a backend on an AMD64 server. Setup compares the images' content digests and refuses other images.
- Agents carry labels; a workspace or a suite can require one. Each queued run goes to the least busy matching agent,
  a run stays with its agent to the end, and capacity is counted per agent. Agents can be drained and revoked.
- An agent host needs no store and no store key. The backend reads a run's input files from wherever the installation
  keeps them, local disk or S3, and sends the agent the ones it does not have before the run starts. The agent checks
  each SHA-256 and removes a file a day after it came once no waiting run needs it.
- Only add hosts you trust: an agent sees the inputs of the runs it is given, and can attract unlabelled runs from every
  workspace by overstating its capacity.
- What one agent sends or how slowly it answers affects its own runs only. A revoked agent's unfinished runs do not
  keep storage they never filled from new runs, uploads, deletions or retention.
- A remote agent keeps its own machine's capacity. On it, one run is never larger than the installation's pool, and
  one organisation's running runs together stay within its cap, which is never above the pool. Different
  organisations can together use more.

### Comparisons say where each run ran

- **Each run records the agent it ran on**: its name at that time, the host's CPU count and memory, architecture,
  operating system and Docker version. A later rename, revoke or hardware change does not alter it. Runs from before
  this release show "Not recorded".
- A comparison shows the agent, its host and the run's size, and warns when the runs used different agents, when the same
  agent's host changed, when the reserved CPU or memory differs, and when the target address means another service on
  another machine (`localhost`, `host.docker.internal`, a container or private name). The API reply gains `agent` and
  `environment.targetReach`; the warnings never block a comparison.
- Run history names the agent on each row once a remote agent is among the listed runs.
- Metadata migration 066. Update remote agents to this release to have their operating system and Docker version
  recorded.

### Retry a rolled-back upgrade without running a command

- **`BEETLE_RETRY_UPGRADE=<operation ID>`** lets setup try a rolled-back upgrade once more when it starts, for
  installations where something else starts the containers. Setup prints the ID. `docker compose run --rm setup upgrade`
  works as before.

### MCP server for agents (decision 080)

- `/.well-known/` answers 404 rather than the app's page, so an MCP client that looks there for OAuth sign-in no
  longer fails with a JSON parse error.
- **Agents can connect to Lab over MCP** at `/mcp`, with a personal access token. Tools list suites and runs, start,
  cancel and compare runs, read results and export scripts; with Can manage they also create workspaces, suites and
  revisions, upload inputs and change settings, including the CPU and memory for runs. It is a client of the public API:
  permissions, limits and audit are the same. **Connect an agent over MCP** in the docs shows how to add it to Claude
  Code without pasting the token.

### Tokens with "Can manage" (decision 079)

- **A personal token can be allowed to manage.** The new **Can manage** checkbox under Profile, My tokens lets a token
  create and edit workspaces, suites and revisions, upload inputs and change settings, including capacity, within its
  owner's roles. It is off by default, existing tokens do not get it, and both token lists show which have it.
- No token can manage users, access or tokens, upgrade, apply retention or delete organisations, workspaces or runs.
- **Settings, Audit** names the token a change was made with and shows the old and new values of a settings change.
- `getAccessMe` says whether a token has Can manage (`tokenCanManage`).
- With OpenID Connect sign-in, every start removes Can manage from tokens that were not made in a signed-in session,
  so a token made while the installation was on loopback never keeps it.

### Lowering CPU and memory

- **An owner can lower the installation's CPU and memory, live, and raise them again.** In 3.7.0 a new installation
  gave each run the whole machine share, so lowering was refused as "Below the per-run ceiling". Per-run CPU and memory
  ceilings, run defaults and organisation caps above the pool now count as the pool and apply again when it is raised.
- Settings, Shared capacity has one action for both directions: **CPU and memory for runs**.
- Lowering the pool or a per-run ceiling (CPU, memory, processes, time limit or output) cancels the queued runs and
  exports that fitted before and no longer fit. Lowering an organisation's cap does the same for its queued runs; caps
  do not apply to exports. Each cancelled run has a note naming who lowered the value, and an audit entry has the
  count. Settings says how many before you save an installation value. Running runs are never stopped, and other saves
  cancel nothing.
- A new CPU or memory value above the pool is refused. So is a pool or organisation cap below the smallest run the
  installed engine accepts. Values saved earlier stay saved and are limited to the pool.
- The offline capacity tool refuses a per-run memory above a lowered pool, and `--share auto` says when it replaces
  one.
- For API clients: the runtime pool can go below the per-run ceilings, and `below_run_ceiling` now means below the
  smallest run an engine accepts.

### Fixed: runs with more than about 2 MB of input files

- **A run whose input files came to more than about 2 MB no longer ends as `artifact_incomplete`.** Rows and bodies were
  written into the k6 script twice while it was built, against a build limit of 4 MiB. Anything past 256 KiB now stays
  in files beside the script. One 8 MiB file and 32 MiB of datasets in one run work with the default 512 MiB of memory.
  All virtual users share one copy of the rows, and the data no longer counts towards the output budget.
- Request bodies of several MiB are rendered in well under a second instead of ten.
- A refused suite configuration now names the fields that are wrong.

### Setup and upgrade

- **Setup downloads the images it needs when the Docker host does not have them**: at first install, on an upgrade and on
  a remote agent's host. It takes up to 15 minutes, never replaces an image that is already there, and says which image
  failed and why (`image_unavailable`). A failed download changes nothing, so run setup again.
- **A run whose engine image was removed from the Docker host waits instead of failing**, on the bundled and on remote
  agents, and says so. Run `docker compose pull` there and it starts by itself. An agent also starts without the image.
- **Fixed: an upgrade stopped with `recovery_required` when the images were given as `name:tag@sha256:…`**, or when
  Docker listed the released images under another spelling than the release file's. Setup now recognises every spelling
  and records the names at each setup and upgrade.
- The `engine-image` and `export-image` containers are gone; they only existed to bring those images in. The Compose files
  keep both names at `scale: 0`, so `docker compose pull` and `up --build` work as before.

### Fixed: a restart of the agent could still lose running tests

- **When the agent was restarted while the cleanup of an earlier run was failing** (the cluster or task runner had not
  answered for a moment), it did not exit until Docker killed it, up to 45 s later. Running engines give up after 30 s
  without an agent, so their runs ended `runtime_lost`. The agent now exits at once and the next one carries on.

### Fixed: script exports of suites with input files, with an S3 store

- **With an S3 store configured, exporting the script of a suite that uses an input file never finished**: it stayed
  "publishing". The agent looked for the file on its own disk; it now copies it from the store. An export that is already
  stuck stays stuck: cancelling does not end it, and setup refuses the upgrade while it is there
  (`upgrade_blocked exports`). Installations without a store were not affected.

### Fixed: run history on PostgreSQL

- **In 3.7.0, on PostgreSQL, the run history page failed with "Internal error"** and `listRuns` with
  `includeCounts=true` returned 500, on the first page of any workspace. SQLite installations were not affected.

## 3.7.0 — 2026-12-23

### Fixed: every input upload answered 503

- **Uploading a file no longer fails with `storage_unavailable` ("its audit record could not be written").** The audit
  action of a chunk upload was the route's path, longer than the 64 characters the store accepts, so the row was refused
  after the bytes were applied, under both loopback and network access. A chunk now has no audit row of its own: the
  `createInput` and `sealInput` rows record the upload, and `npm run check:permissions` fails on an action name that is
  too long.

### Fixed: screens of multi-user access

- Granting a workspace role to a service account without a description (or with one over 254 characters) answered 500
  and left that workspace's Access tab unreadable.
- People who are not Owner or Admin are no longer offered what they cannot open (Settings and Engines navigation, the
  command palette's installation settings and "Start" actions). Engines shows them the engines the agent reported, and
  installation settings says it is for administrators, instead of "Access denied".
- When a change is applied but its audit row cannot be written, the screen says so. The 503's message was not in the
  `ApiError` contract and its `requestId` was not a UUID, so the web app discarded it as "an unreadable response".
- On a phone, the Users, Service accounts, Access, Audit and token tables are cards with labelled values, and the
  installation settings tabs wrap instead of widening the page.

### Who created what, and a more readable audit list

- Runs, suites, saved revisions, inputs and exports record the user or service account that created or started them,
  shown by their current name ("Jane via token ci" for a token). Older ones, and everything made under loopback access,
  still read as the administrator. Metadata migration 062 (SQLite and PostgreSQL); the upgrade floor is unchanged.
- The audit list names the workspace, user, service account, token, suite or run of each row (the id is the tooltip,
  and is shown alone once the thing is deleted) and filters by who, action and workspace.

### Fixed: upgrades and store moves on PostgreSQL stopped at the audit log

- **Upgrading an installation that keeps its metadata in PostgreSQL, or moving one from SQLite to PostgreSQL, failed with `io`.**
  The audit log's numbering column (added with multi-user access, not yet released) refuses copied numbers unless the
  copy says so. Both copies now do, and keep the original numbers.
- **An upgrade across a metadata schema change failed with `recovery_required` and rolled back** when the metadata is in
  PostgreSQL and its user may create schemas (the usual case). The copy was made with the new release's tables, which the
  older data does not have. It now has the older release's exact structure and is migrated after it is verified. Checked
  from every PostgreSQL schema since 3.0.0. The original schema is still kept, so a failed upgrade goes back to it.

### Fixed: an installation that had made a script export could not be upgraded

- **The upgrade stopped with `upgrade_blocked journal_delivery`** and could not get past it, on SQLite and PostgreSQL. The
  agent keeps an export's events, but the backend never reads them, and the check counted them as undelivered. Only a
  test run's unread events block an upgrade now. The recovery tool uses the same check.

### Changed: the agent and chart worker run under schedulers other than Compose

- The agent's check of its own container accepts an unset Docker init flag (it still proves it is PID 1) and capability
  names without the `CAP_` prefix. Both describe the same container that Compose creates.
- The backend image's built-in health check now checks the chart worker's heartbeat when the image runs as the chart
  worker, so a scheduler that cannot replace the check no longer reports it unhealthy.

### Fixed: agent restarts stopped runs, exports under other providers

- **Restarting the agent stopped every running test**, and the run then stayed `finalizing`. The agent now leaves running
  engines alone when it shuts down and the next one reattaches. A restart shorter than 30 s is invisible to the run; an
  engine that ends or gives up while no agent is there closes `runtime_lost`.
- **Runs already stuck in `finalizing` by an earlier restart now close** as errored (`artifact_incomplete`) when the new
  release starts (metadata migration 063, SQLite and PostgreSQL). Such a run no longer blocks the upgrade with
  `upgrade_blocked runs,executions`, as it did.
- **A lost Kubernetes node** closed its run only at the run's own timeout, as `timeout`. Engine pods now leave a silent
  node after 30 s and the run closes `runtime_lost` in about 80 s.
- **Script exports never finished under `kubernetes`, `ecs` or `task-runner`.** They now run on the agent's Docker under
  every provider; only runs go to the chosen one.

### Changed: the task runner's authorization value

- `BEETLE_TASK_RUNNER_AUTH_HEADER`, or `BEETLE_TASK_RUNNER_AUTH_HEADER_FILE` naming a private file, is read by the agent
  at start and no longer written into `agent.json`. Installations that have it there keep working.
- A runner that answers 401 or 403 to a start now fails the run at once as `setup_failed`, instead of after 90 s.

### Fixed: runs on the local launcher install could not reach the agent

- **Every run on an install made by `deploy/local/beetle up` closed errored (`runtime_lost`).** Since decision 074 an engine
  reports to the agent over HTTP on the `targets` network, but `compose.rewrite.yml` (the launcher's Compose file) kept the
  agent on `control` only, so the engine could not resolve the agent's name (`getaddrinfo ENOTFOUND`), exited 75 and the run
  closed errored. The agent now joins `targets` there too, as it does in `docker-compose.yml`. Existing launcher installs
  need the agent container recreated with the new source (a new directory, as the launcher requires for changed source).

### Fixed: PostgreSQL backend restart, engine input integrity, engine link timeouts

- **PostgreSQL installs no longer crash-loop on restart.** A finished run with no result files (errored `artifact_incomplete`,
  `runtime_lost`, `setup_failed`, or a cancel that left none) has its copy released after a restart; two statements in the
  adapter used SQLite's numbered parameters (`?1`), which the PostgreSQL translator refuses, and the refusal ended the whole
  backend (`worker_failed ... getOutputCopyReleaseRequest`). The same flaw made the organisation overview fail on
  PostgreSQL. Both statements now bind positionally. A statement the PostgreSQL store cannot run now fails that operation
  (HTTP `internal_error`, or one background item set aside for this start, with a `statement_failed` log line naming the SQLSTATE)
  instead of ending the backend. SQLite installs and a store that is really gone behave as before.
- **A run whose input object changed under its recorded size no longer stays `active` forever.** The engine detected the
  bad bytes, but its reporter never exited (it could not signal k6's process and waited on its pipes), so the container
  kept running. The reporter now always ends the process; an input that fails its size or SHA-256 check exits 77 and the
  run closes errored as `setup_failed` within seconds. No new reason, no schema change. See decision 075.
- **Engine calls have timeouts.** Every call from the engine to the agent, and every input download, has a connect (5 s),
  idle (10 s) and overall limit; renewal is tried twice per tick and a download start three times. With the network
  blackholed the engine declares itself lost 30 s after its last renewal, exits 75 and the run closes `runtime_lost`, inside
  the 60 s token life (it used to hang for minutes).

### Many users: roles per workspace, personal tokens and machine identities

An installation with network access now lets everyone your OpenID Connect provider admits sign in, instead of one owner.
Beetle Lab keeps no invitation list: who may sign in is decided at the provider. A user is created on first sign-in (keyed by
issuer and subject) and sees nothing until given a role. Roles: **Owner** (exactly one, still claimed by
`BEETLE_OIDC_OWNER_EMAIL`), **Admin** (everything except changing the owner), and per workspace **Member** (edit, run,
export) and **Viewer** (read only). Owner and Admin manage users, workspace access, service accounts and tokens in
**Settings** and **Workspace > Access**, and read an audit list of who changed what. A setting "default role for new users"
(none, or Viewer in every workspace) is off by default. Every route is checked against one permission table; a workspace you
have no role in answers 404. Local access (`BEETLE_ACCESS=local`) is unchanged: one implicit owner. See decision 077.

Tokens and machines. Each user creates personal tokens (**Profile > My tokens**) with a name and an expiry (90 days by
default, 365 at most); they are revocable, shown once, and can do at most what their owner can do now. Scripts that run as a
machine use the identity provider's own access tokens (for example Keycloak client credentials): register the client under
**Settings > Service accounts** and give it Member or Viewer on chosen workspaces. Beetle Lab does not issue machine
tokens. New setting `BEETLE_OIDC_API_AUDIENCE` (unset by default: provider bearer tokens are refused; it must differ from the web client ID); with Keycloak add an audience mapper carrying it to the machine client. A machine identity is registered by its token's `sub`. Metadata schema 61 (PostgreSQL step 61).

Breaking and migration notes:

- The installation token is replaced by personal tokens. The existing token keeps working and became a token named
  "Installation token (migrated)" owned by the Owner, without an expiry; revoke it when you have replaced it.
- New tokens start with `blt_` (the 43 characters after it are the old format). Tokens now expire.
- `GET`, `PUT` and `DELETE /api/v2/installation/automation-token` are gone; use `POST /api/v2/access/tokens`.
- A bearer token (or provider token) reaches only the automation surface: reads, start, cancel, compare and export. It
  never reaches access management, settings, retention, upgrade or the storage check.
- The organisation overview and the retention, capacity, upgrade and storage controls are for Owner and Admin only.
- Bad bearer attempts are limited per client address (60 provider-token failures a minute), never for everyone: a Lab token is
  never limited and one client's failures do not refuse another's. The bundled proxy now sends the client's address to the
  backend as `X-Beetle-Client`; behind another proxy in front of it, its clients share that address for this limit.
- A person who is not the Owner can now sign in (they see an empty state). Disable them in **Settings > Users**, or restrict
  who can sign in at your provider.

### Inputs go straight to the artefact store

With an S3 artefact store bound, the backend now publishes each input to the store when it is sealed, and nothing about a
published input touches local disk: the agent no longer copies inputs to its disk or into the store, and engines read the
backend's objects by signed URL (`BEETLE_ENGINE_INPUTS=store`) or through the agent (`agent`). No per-run objects remain
after a run, whatever its end. Inputs published before the store was bound move to it at the next backend start.
`setup store move artefacts --to local` does not carry inputs back. Without S3, nothing changes. See decision 044.

### Reload mid-run and keep the whole chart

While a run goes, the backend now keeps the chart so far (the approved live series, thinned to at most 600 windows per run),
so reloading the run page shows the whole chart from the start, not only the windows received after the reload. When the
result files are uploaded and the recorded chart exists, the interim copy is removed. A cancelled, errored or `runtime_lost`
run whose files never arrived keeps it as its chart. Works with every engine provider. Metadata schema 60. See decision 076.

### A generic `task-runner` engine provider

An installation can run each engine through any HTTP service that speaks a small published contract
(`docs/system/contracts/task-runner.md`): set `BEETLE_ENGINE_PROVIDER=task-runner`, `BEETLE_TASK_RUNNER_URL`,
`BEETLE_TASK_RUNNER_SERVICE` and `BEETLE_TASK_RUNNER_TASK` at first setup (and `BEETLE_TASK_RUNNER_AUTH_HEADER` if the
runner wants an `Authorization` value). You register the engine as a task on the runner; Lab starts a run per engine with
the attempt id as the idempotency key, overrides only CPU, memory and its two link variables, watches it, and stops it on
cancel. A runner that answers 429 or 503 is asked again for up to 25 seconds; a run the runner loses, ends itself or
vanishes closes as `runtime_lost`, and the runner's out-of-memory flag closes it as `memory_limit`. Checked against a
runner built from a local checkout (`tools/qualification/task-runner/qualify.sh`: finished, cancel, out of memory, engine
killed, held then admitted). See decision 061.

### A `kubernetes` engine provider; `ecs` is marked experimental

An installation can run each engine as a Kubernetes Job instead of a local Docker container: set
`BEETLE_ENGINE_PROVIDER=kubernetes`, `BEETLE_K8S_NAMESPACE` and `BEETLE_K8S_IMAGE` at first setup (and
`BEETLE_K8S_KUBECONFIG`, or run the agent in the cluster). One Job per run, `backoffLimit: 0`, only CPU, memory,
environment and command set by Lab; the namespace, ServiceAccount and a Role limited to jobs and pods come from
`tools/qualification/kubernetes/manifests.yaml`. The namespace enforces PodSecurity `baseline` (not `restricted`): the
engine's reporter needs root with `SETUID` and `SETGID` so k6 cannot read the run's token. A pod Kubernetes evicts or
deletes, or whose status stays unknown past the token's life plus 30 seconds, closes the run as `runtime_lost`; an
`OOMKilled` engine closes it as `memory_limit`. Engines reach the agent over a private address. It was qualified on a
kind cluster (`tools/qualification/kubernetes/qualify.sh`: finished, cancel, out of memory, pod deleted, unknown status).
Fixed: the `ecs` provider reported a runtime id the Journal refused at retirement. The `ecs` provider is now documented as
**experimental**: it has only been checked against moto and a local Docker double, never on real AWS. See decision 061.

## 3.6.0 — 2026-12-22

### An `ecs` engine provider, and engines read inputs from S3

An installation can run each engine as an Amazon ECS task instead of a local Docker container: set
`BEETLE_ENGINE_PROVIDER=ecs` with `BEETLE_ECS_CLUSTER`, `BEETLE_ECS_FAMILY`, `BEETLE_ECS_SUBNETS` and
`BEETLE_ECS_SECURITY_GROUPS` at first setup. Tasks use your task definition, run on Fargate unless you choose Fargate Spot
or EC2 capacity, are tagged with the installation and attempt, and are stopped and reaped by those tags. Only CPU, memory,
environment and command are overridden. A task the platform ends, or one whose status stays unknown past the engine's token
life plus 30 seconds, closes the run as `runtime_lost`; an out-of-memory container reason closes it as `memory_limit`.
With an S3 artefact store, `ecs` engines (or any provider with `BEETLE_ENGINE_INPUTS=store`) read their input files from the
store through short-lived signed URLs; secrets still come through the agent. The agent now also reads `BEETLE_S3_*` and `AWS_*`
from `.env`. Fixed: installed `engineProvider` settings (including `maxRunSize`, `maxConcurrentEngines`, `callbackPort`) were ignored by the agent. The real-AWS command list is in `tools/qualification/ecs/`; agents never run it. See decision 061.

## 3.5.0 — 2026-12-22

### Engines report to the agent over HTTP

The `k6` engine container no longer mounts the agent's staging folders. It fetches its inputs from the agent,
sends live charts while the test runs, and uploads its result files when k6 exits; the agent checks each file's
size and SHA-256 before it counts. A run whose engine disappears now ends as `runtime_lost` ("Engine lost") instead
of `artifact_incomplete`. Installations upgrade without changes; the agent also joins the targets network to
take the callback. See decisions 074 and 075.

## 3.4.0 — 2026-12-22

### Engine containers come from a provider port

The agent now gets, watches, stops and removes engine containers through one provider port, and the
Docker backend is its `docker` provider; nothing changes for a run. An installation may add an optional
`engineProvider` setting (`provider`, `maxRunSize`, `maxConcurrentEngines`) that lowers the largest run
and the most engines held at once, checked before an engine is created; without it the per-run ceilings
and `maxConcurrent` apply as before, and installations set up earlier load unchanged. See decision 061.

### A run gets the CPU and memory it asks for

A run request that names CPU and memory, through the API or when re-running a saved revision, now
gets them, within the organisation's cap and the per-run ceilings; they used to be ignored. A new
suite with no history gets the workspace run default instead of the organisation's whole cap, so
several new suites run side by side instead of waiting for each other. See decision 036.

## 3.3.0 — 2026-12-18

### Measured defaults for run concurrency

A run's default reservation is now 64 PIDs and 16 MiB of output, down from 128 PIDs and 64 MiB; the
pool is 512 PIDs and 256 MiB of output, up from 256 PIDs and 128 MiB. A new installation therefore fits
eight runs by PIDs and sixteen by output, where it fitted two. The per-run ceilings stay at 128 PIDs and
64 MiB, so a test that needs more can still ask for it. The numbers come from k6 runs on local Docker: a
run peaked at 43 PIDs and wrote about 1 MiB in 3 minutes. The agent's CPU cost for watching one run's
output is now counted as 75 m instead of 125 m (measured 50 to 55 m), so 13 runs fit one agent instead of 8. Existing installations keep the pool and defaults they were set up with.

### Cheaper output guard scans

Each guard scan still measures every file every 250 ms, but replays a directory's listing while the
directory is unchanged and has been quiet for 2 s, and takes one stat per file instead of a directory
read and two stats. Limits, interval and stop bounds are unchanged; a changed or busy directory is
walked in full as before, and every listing is refreshed at least every 2 s.

### No fixed limit of eight runs per agent

An agent no longer stops at eight tests. The CPU queue decides: a run starts when its CPU fits the
host beside the runs already going and its output watch fits the agent's own CPU; otherwise it
shows **Waiting for CPU**. The configured `maxConcurrent` (at most 64) still applies. See decision 063.

### Stopped runs get their chart back

A run you stop early now gets its chart rebuilt from the metrics it recorded. A separate chart worker
container does the work with its own CPU and memory limits, one run at a time, so a busy machine no
longer loses the chart. Results shows "Chart being rebuilt" while it works and one sentence if it
cannot. The worker adds 1 CPU and 256 MiB to what the stack keeps for itself, so give Docker at least
4 CPUs.

## 3.2.0 — 2026-12-18

### Upgrades migrate on start

Put the new release's `docker-compose.yml` in place and run `docker compose up -d`: setup sees the
new images, backs up, migrates, health-checks the new backend and agent and activates them, then
they start. A failed check rolls back to the backup. `setup upgrade` still runs the same steps by
hand.

### PostgreSQL installations from 3.0.0 can upgrade

3.0.0 created PostgreSQL metadata at schema 53, below the first migration step, so its upgrade was
refused. Step 54 (set-aside attempts) now carries it forward; steps 54 to 57 were checked against a
3.0.0 database on PostgreSQL 19 and match a fresh installation's schema.

### Clearing a set-aside run takes effect without a restart

Background clean-up that had already skipped a cleared run in the running backend now picks it up
again at once; before, it waited for the next backend restart.

### One Compose file and one settings file

A release now ships `docker-compose.yml` and `env.example` only. The store, OpenID Connect,
recovery and history files are gone: their settings are in `env.example` (copy it to `.env`), and
backup, restore and the history viewer are services you start by name (`docker compose run --rm
recovery`, `docker compose up -d history`). To reach your own S3 or PostgreSQL, or an identity
provider, set `BEETLE_BACKEND_INTERNAL_ONLY=false`; any S3-compatible store works (MinIO, RustFS,
Garage, R2, AWS).

### Each release attaches the source of the software in its images

`sources.tar.gz` holds the Alpine recipes and upstream sources for every package in every image,
the k6 source and a list of every package with its version and licence, as the GPL and AGPL ask.

## 3.1.0 — 2026-12-18

### The owner can clear a set-aside run once its records agree again

A set-aside run's banner now offers the owner "Check again and clear". The backend re-runs, in one
metadata transaction, every check that sets an attempt aside (deletion facts with the full stopped
history, retained events, the copy-release row and any deletion intent). Only if they all pass is the
marker removed, and a permanent `attempt_set_aside_clearances` row records the marker, the time and
the actor. Otherwise the answer is 409 `conflict` with the current reason and nothing changes. The
route is `POST …/runs/{runId}/set-aside-clearance`; it takes the browser session and CSRF only, the
automation token is refused, and the upgrade fence refuses it like other writes. Metadata schema 57.

### The upgrade checks free space, and the Upgrade screen names what would stop it

`setup upgrade prepare` now refuses `upgrade_blocked insufficient_space` before it writes anything
when the volume cannot hold the safe copy of the data root plus a margin of 10 % of it, at least
256 MiB; stderr names the space needed and available (decision 071). Settings › Installation ›
Upgrade lists **Pre-checks** before anything stops: free space with the same margin, how the
metadata will be migrated (in the safe copy, as a PostgreSQL schema copy, or in place, where you
back up the database first), and, as you open **Prepare upgrade** with a newer release known, that
release's floor, read once from GitHub with the same privacy as the release check, refused with
"Upgrade to F or later first" when this installation is below it. `getUpgradeStatus` carries the
space and metadata checks as `preChecks`. Upgrading by changing image tags, with the new version
migrating on start, is not built yet.

### Charts of finished runs open faster with an S3 artefact store

With an S3 artefact store, opening or comparing a finished run's charts downloaded its metric
history (up to 32 MiB) from the bucket every time. The backend now keeps recently read artefacts in
a disk cache of about 512 MiB under `data/backend/chart-cache/`, checks each one against its recorded
SHA-256 before serving it, and goes back to the bucket for anything missing or damaged. The cache can
be deleted at any time; it stops filling and empties itself when the disk nears the backend's
free-space reserve, and deleting a run removes its entries. Chart and latency-attribution replies for
finished runs now carry `Cache-Control: private, max-age=31536000, immutable`, so the browser reuses
its own copy; replies for runs still in progress stay `no-store`. Installations on local files are
unchanged. See decision 068.

### The run queue says when a run is waiting for CPU

A run that waited because the runs already admitted left too little CPU showed the same
"waiting for enough capacity" message as one short of memory or PIDs. It now shows
**Waiting for CPU**, and the run queue API reports `capacityBlockReason: cpu_unavailable`. Admission
also counts each run's output guard against the agent's own CPU; an agent still runs at most eight
tests at once. The backend's metadata schema moves to 55. See decision 066.

### One run with inconsistent records no longer stops the backend

When the backend found that the stored records of one run disagreed with each other — for example
its saved output no longer matched its receipt — it stopped, and Docker Compose restarted it only
for it to stop again on the same run. It now sets that run aside instead: the run's page says
**This run was set aside** with the reason and when, the API shows it as `setAside` on the run,
background clean-up skips it and it cannot be deleted, while every other run carries on. The backend
logs one `attempt_set_aside` line for it. A lost database connection, a disk error or any other
storage fault still stops the backend, as before. See decision 064.

Applying a retention preview now does the same: if one of the selected runs turns out to be
inconsistent, the backend sets that run aside and refuses the apply with 409 `conflict` instead of
stopping. Preview again and apply; the set-aside run is left out.

### An absent OpenTelemetry collector no longer slows runs

With export on and the collector's host name no longer resolving (the collector container
stopped, for example), each signal's retry waited 5 s for the failed name lookup on the
service's shared worker threads, and the backend's calls to the agent queued behind them: runs
took 13-19 s longer in the 3.0.0 collector qualification. The backend and agent now share one
lookup of the collector's name at a time and remember a failure for 10 s. Export still drops and
reports what it cannot send.

### Upgrades on PostgreSQL no longer need `CREATE` on the database

An installation whose metadata is in your own PostgreSQL used to refuse to upgrade with
`upgrade_blocked store_privileges` unless its database user could create a schema. Without that
privilege the upgrade now migrates the bound schema in place, in one transaction, so a failure
leaves it exactly as it was; nothing asks you to confirm. With `CREATE` it still migrates a copy and
rolls back to the untouched original on its own. A rollback after an in-place upgrade cannot return
the metadata: back up the database before you upgrade, and to go back restore that backup and start
the previous release. `setup upgrade` results and `status` say which path was taken
(`metadataPath`: `schema_copy` or `in_place`) and whether a rollback returns the metadata
(`metadataRollback`: `automatic` or `operator_backup`). See decision 067.

## 3.0.0 — 2026-12-17

`setup upgrade` still upgrades from 2.0.2 or later in one step; the floor is unchanged. This is a
major release because of two breaking changes. Before you upgrade:

- **Network installations** (`BEETLE_ACCESS=network`): configure OpenID Connect sign-in first
  (`BEETLE_OIDC_*` and `compose.oidc.yml`). Without it the new backend refuses to start. Loopback
  installations are unaffected.
- **Scripts that used `automation.js`:** the client is gone. Create an automation token in
  Settings › Installation › Automation and call the HTTP API with `curl`, or with the
  `tools/release/api.sh` helpers.

### A busy metadata store no longer restarts the backend

Run delivery shares the metadata store's queue of 32 waiting requests with the API. When a
busy moment filled it, delivery skipped its turn only for an Offer read or an event batch; any
other refused request stopped the agent connection and the backend exited, answering 502 until
Docker Compose restarted it. Every delivery request now treats a full queue as busy and retries
on its next turn, as the capacity poller and output transfers already did. Nothing is lost: a
skipped turn had written nothing, and the next one repeats the same reads and acknowledgements.
Storage faults and inconsistent stored state still stop the backend, as before.

### Heavy staging and collection no longer starve the output checks

Copying a run's inputs and reading back other runs' outputs now share two of the agent's four file
threads, so the output checks of running tests always get a turn. Before, a burst of file work could
hold every thread long enough that a run was stopped as `artifact_incomplete` although nothing was
wrong with it. One agent still runs at most 8 tests at once: measured at one CPU, more would still let
the checks fall behind. See decision 063.

### An agent runs at most 8 tests at once

One agent now runs at most 8 tests at the same time, even when its `maxConcurrent` setting allows
more; further runs wait in the queue for a free slot instead of starting. With more at once, the
agent's output checks could fall so far behind that a run was stopped as `artifact_incomplete`
although nothing was wrong with it. Runs already in flight when you upgrade all finish. See
decision 063.

### Automate with curl and an automation token; the CLI client is gone

Scripts, CI and AI agents now call the HTTP API directly with one **automation token**. Create,
replace or delete it in Settings › Installation › Automation; the app shows it once, and the
installation keeps only its SHA-256 digest. Send it as `Authorization: Bearer …`: it can read
everything and start, cancel, compare and export runs, but cannot change settings, suites, inputs
or itself. It works on loopback and with OpenID Connect sign-in. **The `automation.js` client in
the backend image has been removed**: move pipelines to `curl`, or to the `tools/release/api.sh`
helpers in the checkout (see the guide "Automate from CI"). The owner can also time the data volume
over HTTP with `POST /api/v2/installation/storage-check`. The installed capacity raise stays a host
command, as it needs the services stopped. See decision 059.

### Network access requires sign-in with your identity provider

An installation opened over a network (`BEETLE_ACCESS=network`) no longer lets anyone who
reaches it in. Its one owner now signs in through an OpenID Connect identity provider, such as
Keycloak or Entra ID, configured with `BEETLE_OIDC_ISSUER`, `BEETLE_OIDC_CLIENT_ID`,
`BEETLE_OIDC_CLIENT_SECRET` (or `_FILE`) and `BEETLE_OIDC_OWNER_EMAIL`, and the new
`compose.oidc.yml` overlay. The first sign-in with that verified email claims the installation;
later sign-ins are recognised by the provider account. A new sign-in ends the earlier session,
and sign-in failures show a fixed reason. Loopback installations still sign in automatically.
**Configure OIDC before upgrading a network installation**: without it, the new backend refuses
to start. See decision 058 and the guide "Sign in with your identity provider".

### The backend no longer restarts when the agent forgets a finished run

After a run's output is finalized, the agent may drop its copy of the run. If the backend's next
event poll for that run then got "attempt not found" or an expired cursor, it tried to record the
problem against a log that was already complete. That was refused with `not_found`, the agent
connection stopped with `dispatch_failure` and the backend exited, so requests got 502 until Compose
restarted it. Such a reply is now accepted without writing anything. Separately, after the agent
reported a run's attempt released, the backend read the run again to check for a cancellation; if the
run was finalized and deleted in that moment, the same failure followed. A released attempt has
nothing to cancel, so that read is skipped.

### `agent_runtime_failed` names the failing operation's codes

When the backend's agent runtime stops, its `agent_runtime_failed` log line now carries the failing
operation's fixed error `codes` (for example `["not_found"]`, or `unknown` for anything outside the
fixed set) beside its `reason`. Before, the code showed up only later, in `shutdown_failed`.

### A run survives a short stall of the agent's staging disk

When the agent's staging disk stops answering, its output scans go stale. Until now that
stopped every active run within 2 s, errored with `artifact_incomplete`. A run that has been
measured at least once now keeps running for up to 30 s without a fresh scan: output limits
cannot be measured during the stall, so they are enforced on the first fresh scan after it,
and a run that went over its output budget meanwhile is then stopped with `output_limit` as
before. A stall longer than 30 s still ends the run with `artifact_incomplete`. New runs still
wait while the agent reports the stall (decision 042). See decision 052. The same
change was withdrawn before 2.3.0 because of a fault in its qualification case, now fixed.

### The telemetry release check repeats once when its runner slows

Release qualification's `telemetry` profile failed its first arm64 attempt in 2.2.1 and 2.4.0
although agent code had not regressed: the hosted VM got less CPU (the same 4000 requests cost the
agent about 45% more CPU time), and only that job's rerun passed. Before each trial the profile now
times a fixed CPU-bound calibration and reports it. If a measured trial's calibration is more than
10% slower than the median, the attempt is inconclusive and the comparison runs once more on a
fresh installation; a second inconclusive attempt fails the release. On a steady runner the 5%
target is unchanged. The public report is now version 2 and keeps every attempt. See decision 062.

### Metadata can live in a PostgreSQL database you run

A fresh setup with `BEETLE_DATABASE_URL` (and the store overlay) now keeps metadata in a
PostgreSQL 19 database: setup checks the server and privileges, creates the schema and a marker
row naming the installation in one transaction, and records the binding. An existing installation
moves its metadata there and back with `setup store move metadata --to external|local`, offline;
every table is copied in one transaction and checked by row count and digest before it commits,
and a mismatch switches nothing. The supported database round-trip time is 1 ms or less: setup
and the move measure it and print the warning `metadata_store_slow` above it, without refusing.
`setup upgrade` copies the metadata schema into `beetle_<operation>` in the same database,
verifies and migrates the copy in one transaction, and binds it only then; a failed health check
rolls back to the untouched original, and activation keeps the previous schema until the next
upgrade. It needs `CREATE` on the database (`upgrade_blocked store_privileges` before anything is
written otherwise). Capacity changes write the bound schema. Backups already refuse an
installation with an external store. A database whose collation is not `C` now finds runs by ID
prefix correctly. Retention Apply and the cleanup of settled runs now work on
PostgreSQL metadata as on SQLite. A new release profile, `external-postgres`, runs the packaged images on
PostgreSQL (an outage mid-run and both moves); it reports only until it has passed.

### The agent reports whether its host is idle and how hot it is

On a Linux host whose kernel counters match the Docker daemon, the agent now measures whether
the host is idle (daemon CPU use below 25% for three samples in a row) and the hottest thermal
zone under `/sys/class/thermal`; elsewhere both stay unknown. The agent `/healthz` shows them as
`sensors`. They only report by default: a run that asks to prefer an idle host now waits while
the host is busy, as the run contract always said. `compose-capacity --require-sensors
idle,thermal` holds new runs while a reading is unknown, and `--thermal-max-celsius 85` holds
them while the host is hotter; both are offline changes recorded in the configuration selector,
which moves to version 3 in `setup upgrade`.

### More resource gauges over OpenTelemetry

The backend exports the 256 MiB metadata floor (`beetle.disk.backend.floor`) and which low-space
level is in force (`beetle.storage.low{level}`). The agent exports output guard freshness
(`beetle.agent.guard.{watched,ready,oldest_scan_age}`), the age of its host observation
(`beetle.agent.observation.{age,known}`) and the idle and thermal readings
(`beetle.agent.sensor.{idle,thermal}`). None names a run or attempt.

## 2.4.0 — 2026-12-17

`setup upgrade` still upgrades from 2.0.2 or later in one step; the floor is unchanged.

### A run whose activity log is blocked now ends

A run's activity log could stop for good: too many events for its output budget
(`quota_exhausted`), or a fault in which the agent had already pruned events, sent a different
event at a stored position or forgot the attempt (`cursor_expired`, `replay_conflict`,
`missing_receipt`). The run then stayed `finalizing` for ever, could not be deleted or run
again, kept its output budget charged and left the agent's copy of its events on disk. Once the
run's final event number is known, the log now closes on its own: the events already stored are
kept, the agent is told to drop the rest, and the run ends with its normal result, which never
depended on events. `listRunEvents` reports such a log as `coverage` `partial` with its
`blockedReason`, and the run page says "Activity log partial". Fault closures also log one
`event_log_closed` line. A run whose agent forgot the attempt before its output was collected,
which only Journal corruption can cause, still stays `finalizing` with its capacity held. The upgrade adds metadata schema 49 (decision 055).

### Retiring a workspace removes everything in it

Retiring a workspace now removes all it holds, pinned runs and runs with notes included, and
frees their storage in the background. Retirement releases the workspace's pins in the same
transaction, and the backend then begins the ordinary deletion of every ended run and of every
published or failed input, revision-pinned ones included, at most 32 a turn; bytes are refunded
only once removal is proven. Suites, saved revisions, receipts and the namespace marker stay as
metadata. Before you confirm, the dialog shows what will be removed: runs (how many pinned and
how many with notes), suites and saved revisions, inputs and the storage to be freed, read from
the new `GET …/workspaces/{workspaceId}/retirement-preview`. Before, pinned and noted runs and
all inputs of a retired workspace stayed charged for good. Metadata migration 050 releases the
pins of workspaces retired earlier, so their contents are reclaimed after the upgrade
([decision 056](docs/decisions.md#056-retiring-a-workspace-removes-everything-it-holds)).

### Finished runs no longer fill the agent's storage

Once the backend has finalised a run's output, it now tells the agent so, and the agent deletes
its own staging and output copy of that run. Results, charts and downloads were already served
from the backend's copy, so nothing you read changes. Before, the agent kept every copy until the
run was deleted and counted it against its output pool, so with manual retention finished runs
eventually made new runs wait with `output_unavailable`. Runs that finished before the upgrade
are released the same way after it. A released run still occupies one of the agent's 4096 hold
slots until it is deleted. Standalone export output is unchanged
([decision 057](docs/decisions.md#057-the-backend-releases-the-agents-copy-once-finalised)).

## 2.3.0 — 2026-12-14

`setup upgrade` still upgrades from 2.0.2 or later in one step; the floor is unchanged.

### New work pauses while the data volume is low on space

Beetle now keeps a fixed 256 MiB floor of free space on its data volume for its own records. When
free space falls to the free-space reserve plus that floor (512 MiB with the default reserve), new
runs, retries, exports and uploads are refused with the retryable 503 `capacity_unavailable`
before anything is written; at 256 MiB, new suites, suite revisions, folders and upload chunks are
refused as well. Reads, cancellation, deletion, retention and work already running carry on, and
everything reopens on its own once space is freed. The app shows "Disk space is low; new runs are
paused until space is freed", the installation status carries `storageLow` (`reserve` or `floor`),
`GET /api/v2/capacity` answers `reason: "storage_low"` (after `storage_stalled`, before
`object_store_unreachable`), and `/health/ready` reports `not_ready` with reason `storage_low`;
`/healthz` stays healthy. Before, a run waited silently in the queue while capacity said it was
accepting.

### Backend free space is known without the agent

The backend now reads the free space of its own data root every 5 seconds on its own, instead of
only beside a reply from the agent. The installation status and the upgrade view's free-space
figure show it even while the agent is disabled, starting or unreachable; a reading that is more
than 15 seconds old shows as unknown, never as a stale number.

### OpenTelemetry export adds traces and logs

With an OTLP endpoint set, the backend and agent now also send traces and logs
([decision 054](docs/decisions.md#054-opt-in-opentelemetry-traces-and-logs)). Each API request, each
backend-to-agent call and each agent request is one span named by its method and route; a
backend call and the agent's span for it share a trace through `traceparent`, and agent spans
name their run phase (`dispatch`, `collection`, `finalization` and so on). Spans carry only the
method, route, status, phase and UUID identifiers. The JSON diagnostic lines both services
already write become log records, with each field checked again so free text, paths and URLs
never leave; plain-text lines and standard output, which carries the startup token, are never
sent. Each signal holds at most 2048 records and one request in flight; a full queue or an
unreachable collector drops and counts, logged at most once a minute, and never delays a
request or a run. Settings are the standard ones: `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`,
`OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`, `OTEL_TRACES_SAMPLER` (default `parentbased_always_on`),
`OTEL_BSP_*` and `OTEL_BLRP_*`; traces and logs use `http/protobuf` only. An endpoint set for
metrics now sends all three: set `OTEL_TRACES_EXPORTER=none` and `OTEL_LOGS_EXPORTER=none` to
keep metrics only. With no endpoint, nothing is loaded, as before.

### Choose which series the whole-run chart plots

The whole-run chart on a live run and on its result now has a **Series** menu in place of the
p95/Requests switch. A live run offers p50, p95 and p99 latency, requests and failed requests a
second, the failed share, checks passing, busy and allocated virtual users, and, for each endpoint
the live view follows (at most six), its p95, requests a second and failed share. The result
replays the same chart from its recorded chart history, which keeps run totals only, so endpoint
and checks series stay live-only there. One chart plots up to four series of one unit; choosing
another unit replaces the selection. Values are the windows the page already reads: no new read,
API or stored state.

### The run page follows activity live instead of polling it

A running Run's activity now arrives over the run event stream
(`GET …/runs/{runId}/events/stream`, decision 047) instead of a `listRunEvents` read every
2 seconds, so a watched run no longer adds those reads, or their busy refusals, while it runs.
One stream serves every panel of the page. Execution activity says when it is live, when it is
reconnecting (the stream's 5-minute close or a dropped connection), when storage was busy, and
when the run ended. If the stream is refused (for example all 8 streams are open) or sends
something unreadable, the page goes back to the 2-second reads and says so. The stream closes
while the tab is in the background and resumes where it stopped.

### The backend no longer restarts when a run finishes during an event poll

The backend polls each run's events in separate steps (read the cursor, ask the agent, store
the batch) while output collection finalizes the run on its own. When finalization landed
between two of those steps, the next step was refused with `not_found`, the agent connection
stopped with `dispatch_failure` and the backend exited, so requests got 502 until Compose
restarted it. A finalized run's event cursor is now read as final and the agent's empty batch
at that point is accepted without writing anything; late events, changed replays and foreign
bindings are still refused.

### Known issue: k6 2.4.0 carries upstream Go advisories

The engine and export images bundle the upstream k6 2.4.0 binary, built with Go 1.27.3 and
`golang.org/x/net` v0.62.0. Five HIGH advisories apply to it (CVE-2026-97044, -97047, -97048,
-97049, -97053: hostname conversion, response header count and Content-Type or
Content-Disposition parsing, and a proxy observation issue). k6's next 2.x release carries the
fixes; Beetle Lab moves to it in a patch release. Until then, point runs only at targets you
trust. The release's SBOMs and scan reports list the advisories.

### Run again repeats exactly what a run ran

**Run again** on an ended run (passed, failed, errored or cancelled) now asks the backend to
retry it: `POST …/runs/{runId}/retry` with only `scope` and `requestId` creates a new Run from
the original's recorded revision, engine profile, budget, execution policy and settings
snapshot, so later settings changes do not alter it. The original Run is never changed. The new
Run carries `retryOf`, and its page shows "Retry of run …" linking back; every other Run reads
`retryOf: null`. A retry is admitted like a new run: the upgrade pause, a storage stall, an
unreachable artefact store and a full queue refuse it, and the same `requestId` returns the
first reply. A run that has not ended is refused with 409 `conflict` (reason `active`), one being
removed with reason `cleanup_in_progress`, and one whose revision or inputs are gone with 404.
Before, Run again re-sent the run's values as a new `createRun`, which re-read current settings.

### Run results and exports can live in your own S3-compatible store

A fresh installation set up with `BEETLE_S3_BUCKET` (and optionally `BEETLE_S3_ENDPOINT`,
`_REGION`, `_PREFIX` and `_FORCE_PATH_STYLE`, through the `compose.stores.yml` overlay)
publishes run results and exports to that bucket instead of the data volume. Credentials come
from the standard AWS chain and are never recorded. Setup first writes a small marker object,
`<prefix>/beetle-installation.json`, and then records the store in the installation; every
start checks that the bucket still holds this installation's marker and refuses with
`binding_changed` if it does not. Staging, metadata and uploads stay local. An installation set
up without these settings is unchanged.

When the store does not answer, Beetle keeps running: `/healthz` reports
`object_store_unreachable`, the app shows "The artefact store is unreachable; new runs are
paused until it answers", new runs, exports and retention applies, and downloads and charts
read from the store, get a retryable 503 `storage_unavailable`, and results already collected
wait in local staging until the store answers again. The installation status gains
`storeStatus`, and `GET /api/v2/capacity` answers `accepting: false` with the reason
`object_store_unreachable`, so a client sees why new runs are refused (decision 051). Deleted results are recorded as removed only after the store confirms the
object is gone.

### Move an installation's results to or from your S3 store

With the services stopped, `docker compose run --rm --no-deps setup store move artefacts
--to external --operation-id <uuid>` copies every published run result and export of an
existing installation into the bucket named by `BEETLE_S3_*`, checks each copy, and only then
switches the installation to the bucket. `--to local`, run with the recorded settings, brings
them back to the data volume. The move refuses while runs, exports or deletions are unfinished,
resumes where it stopped when you run it again with the same operation ID, and keeps the source
copies; a copy that fails its check stops the move without switching. Until an interrupted move
finishes, setup and the backend refuse to start with `store_move_required`.

### Backups, upgrades and releases with your own S3 store

A cold backup of an installation whose results are in your S3 store now stops with
`external_store` before it touches anything: Beetle Lab cannot snapshot your bucket. Move the
results back with `setup store move artefacts --to local` first, then back up. `setup upgrade`
reads the bucket's marker before it changes anything and stops with `upgrade_blocked
store_unreachable` when the store does not answer, or `binding_changed artefact_store` when the
marker is gone; the new version's health check reaches the store with the same settings. Each
release now publishes `compose.stores.yml` next to `docker-compose.yml`; pass both files with
`-f` on every command. A new release profile, `external-s3` (amd64 only), qualifies setup,
outages, upgrade and the move in both directions against versitygw v1.12.0; other
S3-compatible stores, AWS S3 included, are compatible but not qualified. See
[bring your own stores](https://www.beetlestance.com/lab/docs/guides/bring-your-own-stores/).

### Released images carry signed provenance and SBOMs

Every image published to `ghcr.io/beetlestance/beetle-lab` from this release on has a
signed SLSA build provenance attestation that names the Release run that published and
signed it, and records the CI run and the exact source revision that built it; and each platform image has a signed CycloneDX SBOM. Signing is
keyless, through GitHub Actions and Sigstore. Verify an image with the GitHub CLI, using a
digest from the release's `docker-compose.yml`:

```sh
gh attestation verify oci://ghcr.io/beetlestance/beetle-lab@sha256:<digest> --owner beetlestance
```

The release itself checks these attestations before it publishes the installer and the
version. See [verify the images](https://www.beetlestance.com/lab/docs/concepts/security/#verify-the-images).

### The previous release works again after a rollback

After `setup upgrade` rolled back, on its own or with `setup upgrade rollback`, the
upgrade's receipt stayed in `upgrade/receipt.json`. The release you went back to could
not read a newer receipt, so its `setup origin` (and its `setup upgrade`) stopped with
`recovery_required`. A rollback now moves the receipt into its operation's directory as
it finishes, so the previous release finds none. `setup upgrade status` with the newer
setup, the app's **Rolled back** screen and `docker compose -f docker-compose.previous.yml
up -d --no-build` work as before.

A rollback made by 2.2.1 or earlier still leaves the receipt in place. If the previous
release then stops with `recovery_required`, first check that `setup upgrade status` with
the newer setup reports `rolled_back`, then move the receipt aside:

```sh
docker compose run --rm --no-deps --entrypoint sh setup \
  -c 'cd "$BEETLE_COMPOSE_HOME/upgrade" && mv receipt.json receipt.rolled-back.json'
```

### A stalled file status check counts as a storage stall

When the disk stops while the backend checks the status of a file it already has open
(output publication, deletion, history or an upload), Beetle now shows its stalled-storage
banner and holds new work until the disk answers, as it already did for every other file
operation.

### Raw k6 log, kept for 90 days

Each run now keeps what k6 wrote to its error output, up to 64 KiB, as
`k6-native-log.txt` in the **Artifacts** tab. A longer log is cut at 64 KiB and
ends with a line saying how much was kept. Until now only redacted codes and
warning counts were kept, so the original wording of a k6 error was lost.

The raw log can contain target URLs and error text from your service, so it can be
downloaded for only 90 days after the run was requested, or for as long as the run
is pinned. After that the download answers `410 artifact_expired`. Set
`BEETLE_K6_RAW_LOG_DAYS` (0 to 365,000) to change the window; `0` turns downloads
off. The file is removed with its run, and stays in backups until then. Runs from
earlier releases have no raw log. No migration; [decision 046](docs/decisions.md#046-raw-k6-stderr-is-kept-as-a-bounded-artefact-and-served-for-90-days).

### Reads while a run finishes

- Opening a run's result or events while the run is finishing no longer stops the
  backend's delivery or output collection. Before, two large reads arriving just as
  collection read its next item could make the backend exit and restart.
- Collecting a finished run's output and events no longer refuses result and event
  reads on its own: that work now takes at most one of the backend's two slots for
  large reads.

### Send Beetle Lab's own metrics to your OpenTelemetry collector

Set `OTEL_EXPORTER_OTLP_ENDPOINT` and the backend and agent export their own metrics
over OTLP: slots in use, queued runs and exports, reserved CPU and memory, Docker host
capacity, free disk, storage latency and stalls, and agent readiness. The other standard
`OTEL_*` variables set headers, protocol (`http/protobuf` or `http/json`), interval and
service name, and Compose passes them through only when set. With no endpoint nothing
is loaded or sent. A collector that is down never affects runs: the data is dropped and
logged at most once a minute. The backend and agent are on an internal network, so the
collector joins it; [Send metrics to OpenTelemetry](https://www.beetlestance.com/lab/docs/guides/opentelemetry/)
shows a Compose file for one. Traces and logs are not exported yet.

### Check capacity without signing in

`GET /api/v2/capacity` answers whether the installation accepts new work right now,
without a session: `accepting`, the reason when it does not (`upgrade_pending`,
`storage_stalled`, `object_store_unreachable` or `agent_unavailable`, the first that applies) and whether a new run would start at once or
queue (`slots`: `free`, `full` or `unknown`). It carries no IDs, counts or measurements,
is never cached and allows 60 reads a minute for the whole installation (decisions 047 and 051).

### Follow a run's events as a stream

`GET …/runs/{runId}/events/stream` sends a run's events as server-sent events, so an
`EventSource` or any SSE client can follow a run live instead of paging
`listRunEvents`. Each event's id is a position: reconnecting with `Last-Event-ID`
carries on from the next event, without gaps or repeats. A comment every 15 seconds
keeps the connection open through the bundled proxy, an `end` event closes the stream
once the run has ended, and a reconnect after that answers 204. At most 8 streams are
open at once, they share one storage read at a time so they never crowd out event
collection, and a stream rides out busy storage for about 20 seconds before it asks the
client to reconnect. The web app still polls; moving it to the stream is follow-up work.

### Live numbers stay on screen while a run collects its results

When k6 finished, the live screen lost its numbers for the 6–8 s it took to collect the
run's output: live reads failed with 503 `storage_unavailable`. The agent now keeps the
last live window it checked and returns it, marked `final: true`, until the results
arrive. The live screen, the run's live metrics section and the overview card show those
figures under **Run finished: collecting results** and stop polling. A cancelled run, or
an agent restarted after k6 exited, still reports live metrics as unavailable
([decision 048](docs/decisions.md#048-the-last-live-frame-stays-readable-marked-final-while-a-run-collects)).

API: `LiveMetricSnapshot` has a new optional field, `final` (always `true` when present).
A client that rejects unknown fields must accept it.

### The browser session cookie is no longer stored in plain text

With automatic local access, the backend kept the session cookie itself in
`metadata.sqlite`. It now keeps only the cookie's SHA-256 digest. The upgrade hashes a
stored cookie in place (metadata migration 048), so a signed-in browser stays signed in.

After a backend restart, the backend can hand the session to another browser only once
a browser that already holds it has made a request. If a new browser opens Beetle Lab
first, it gets a new session, and a browser that was already open shows that its session
ended: choose **Reconnect** once. The backup an upgrade takes before migrating still holds
the old cookie; it stops working 8 hours after it was issued.

## 2.2.1 — 2026-12-13

2.2.0 was not published: its release checks failed on a test-harness change, fixed here. 2.2.1 carries everything below.

### Upgrade from any supported release in one step

`setup upgrade` no longer needs you to go through every release in turn. Each
release names the oldest release it upgrades from, and any installation at or above
it upgrades in one step: backup, every migration in order, the health check, then
**Activate**, or the same automatic rollback to the backup if anything fails. This
release upgrades from 2.0.2 or later. An older installation is refused before
anything changes, with a message naming its release and the oldest one supported.

### Check for upgrade checks now

In **Settings › Installation › Upgrade**, **Check for upgrade** asks GitHub for the
latest release straight away, even when the daily check is off, and shows the result
in place: up to date, a newer release with its notes, or that GitHub could not be
reached along with the last successful check. Nothing about the installation is sent.
**Prepare upgrade** is the main button only when a newer release is known; otherwise
it stays available as a link for upgrading from a release you downloaded yourself.

### Slow and stalled storage

- **Startup waits for a slow disk.** The agent and backend now give up only after 5
  seconds with no progress while opening their databases, instead of 5 seconds in
  total, and each migration step is saved on its own. A slow volume starts and
  upgrades more slowly instead of failing; a stalled one says "Storage made no
  progress for 5 seconds" instead of a generic error.
- **New work pauses during a stall.** If a disk operation stops responding, the app
  shows a banner and refuses new runs, exports and uploads; running work continues,
  and you can still read results and cancel. Everything resumes on its own once the
  disk answers. `/health/ready` reports `storage_stalled` meanwhile.
- **Slow storage is reported.** Setup and `./deploy/local/beetle up` time the data
  volume and warn, without stopping, when commits take over 100 ms. Run
  `docker compose run --rm --no-deps setup check-storage` (or
  `./deploy/local/beetle check-storage`) to measure it again. **Engines** and
  **Settings › Capacity** say when storage is slow, and `/healthz` includes the
  latency.

See
[Storage is slow](https://www.beetlestance.com/lab/docs/reference/troubleshooting/#storage-is-slow).

### Upgrading after a source install no longer needs the old image tags

An installation set up from locally built images (for example
`beetle-lab-agent:rewrite`) and later upgraded under the same names could refuse
`setup upgrade` and `setup upgrade status` with `recovery_required` once it moved
to a release file's image names, because Docker had pruned the images it was first
set up with. Setup now also finds the original names on the images the installation
runs now, and the upgrade records them, so later runs need neither the old tags nor
`BEETLE_*_IMAGE` overrides naming them. See
[Image names](https://www.beetlestance.com/lab/docs/reference/troubleshooting/#image-names).

### Restarting a local install no longer fails

On an installation that `./deploy/local/beetle up` set up with 2.1.0 or later, every
later `beetle up` stopped with `invalid_input` before starting anything, because the
launcher's check did not know the release name the installer now records. It accepts
that name now, still checks it, and refuses any other unexpected field as before. Your
data was never changed; run `./deploy/local/beetle up` again.

## 2.1.0 — 2026-12-12

### Safer in-place upgrades

`docker compose run --rm setup upgrade` now checks the new version before you can
activate it. After migrating, it starts the new release with work still paused and,
within 120 seconds, checks that the backend is ready, the agent can run engines, the
runner protocol matches and the Journal belongs to this installation. Only a pass
offers **Activate**.

If the check fails, the upgrade rolls back on its own: it restores the backup taken
before anything changed and records why. Start the previous release again with
`docker compose -f docker-compose.previous.yml up -d --no-build`. If a step of the
rollback itself fails, the installation stops as `recovery_required` with the failed
step and the command that finishes it; `setup upgrade status` shows the whole record,
including earlier failures.

2.1.0 upgrades from 2.0.2 only. On 2.0.1, upgrade to 2.0.2 first.

### Upgrade screens in the app

**Settings › Installation › Upgrade** follows the whole upgrade:

- **Draining** lists what is still running, with a link to each, and lets you
  discard an upload that was never finished.
- While the services are stopped the app says **Beetle is offline for the upgrade**,
  keeps checking, and after ten minutes names `setup upgrade status`. It never
  reports success until Beetle answers again, even across a reload.
- **Awaiting activation** shows the versions, the backup path and each health check
  beside **Activate**; **Rolled back** and **Recovery required** say what happened
  and what to run next.

### The agent no longer goes quiet after the computer sleeps

A clock correction after the host slept could leave the agent unable to run engines
until it was restarted, while it still reported healthy. It now recovers on its own.
If it ever cannot run engines for two minutes, its health check fails with the reason,
and it logs `capabilities_unavailable` after 30 seconds.

### Source installations: one step once

Images built from source are now tagged `beetle-lab-<role>:<version>`. After pulling
2.1.0 and running `docker compose build`, run `docker compose run --rm setup upgrade`
once, as for any upgrade. Installations from the release files pin image digests and
need nothing extra.

### Fixes

- During a drain, cancelling runs and exports, comparing runs and the retention and
  deletion previews were refused, so a drain with queued work could not finish.
- Settings no longer repeats "Set here" beside every value.

## 2.0.2 — 2026-12-11

### Install without the source

The release's `docker-compose.yml` no longer comes from the repository unchanged. It
has no build steps and pins every image to its published digest, so downloading that
one file and running `docker compose up -d` is the whole install. `beetle-lab.env` is
now optional. To use your own Compose file, point it at
`ghcr.io/beetlestance/beetle-lab:<version>-<role>`.

Releases also carry `compose.recovery.yml` and `compose.history.yml`, pinned the same
way, so backup, restore and the history viewer need no checkout either. The Install,
Upgrade, Backup and restore and Change capacity guides now start from the release
files; building from source stays documented beside them.

## 2.0.1 — 2026-12-11

The first published 2.x release; 2.0.0 was prepared but never published.

Beetle Lab 2 is a complete rewrite. It replaces the 1.x single-container application
with separate frontend, backend, agent and k6 engine containers under Docker Compose.

### Upgrading from 1.x

There is no in-place upgrade from 1.x and its data is not imported. Install 2.0.1 as a
new installation ([Install](https://www.beetlestance.com/lab/docs/start/install/)) and
recreate your suites. The `ghcr.io/beetlestance/beetle-lab` single-container image is
retired and no longer supported.

### Highlights

- **Isolated runs.** Every run gets its own k6 container with CPU, memory, process and
  output limits, inside organisation CPU and memory caps.
- **Live, then durable.** Request rate, latency and checks while a run executes; when
  it ends, outputs are sealed with SHA-256 digests and verified before they are recorded.
- **Honest results.** Whole-run figures, a recorded chart, endpoint breakdowns, target
  samples, reports and metrics CSV. Sampled live data never stands in for whole-run
  figures, and a stopped run keeps only what it verified.
- **Compare any two runs** of a suite with exact revisions and inputs pinned.
- **Authoring.** Organisations, workspaces and folders; suites with immutable revisions
  and full history; uploaded CSV and JSON inputs; file, inline and range datasets;
  secret binding references; virtual-user, arrival-rate (including `ramp-until`) and
  fixed-work load shapes with thresholds.
- **Automation.** A public HTTP API with generated schemas, a CLI client, standalone k6
  script exports and downloadable instructions for AI agents.
- **Operations.** Queueing with visible position and capacity reasons, retention rules
  with previews, run pinning, cold backup and read-only historical restore, offline
  upgrades with a sealed backup and rollback until activation, and opt-in HTTPS access
  over a private network for one administrator.
- **Update notices.** The app tells you when a newer release is published and shows
  what's new after an upgrade. Your browser checks GitHub at most once a day and sends
  nothing about the installation; turn it off under Settings › Installation › Upgrade.
- **Documentation** ships inside the app at `/docs` and is published at
  [www.beetlestance.com/lab/docs](https://www.beetlestance.com/lab/docs/).

### Platforms

Linux containers on amd64 and arm64: Docker Engine on Linux, or Docker Desktop.

### Known limits

- Beetle Lab has one administrator and no password. Never expose it to the internet.
- k6 is the only engine; other engines are planned.
- Full release qualification ran on amd64; arm64 ran the short control profile.
