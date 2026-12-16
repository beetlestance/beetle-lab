# Native default Compose qualification

Manual smoke.ts accepts FRONTEND BACKEND AGENT INSTALLER ENGINE EXPORT [CONTEXT].
Supplied local images are built once separately; this tool neither builds nor pulls.
All six revision labels must name the same commit; BEETLE_QUALIFICATION_REVISION
additionally binds CI to its expected checkout. Host/daemon/image architectures
must agree; BEETLE_QUALIFICATION_ARCHITECTURE binds the CI matrix. Fixed public evidence is printed.
It creates a unique project, empty Docker-created root:root 0755 home, dynamic loopback
port and capped synthetic target. No existing user installation or service is selected.
The data volume (decision 037) is a local bind volume over that home (hostDataVolume),
so evidence reads files on the host; cleanup removes the volume after `down`.

Actual public automatic session, k6 pass/artifact, offline export/download, changed
settings, ready setup while Journal is owned, second up and restart are verified.
Installed control reserve must equal actual frontend/backend/agent CPU/memory/PID
ceilings before test admission. Eight current artifact kinds and scoped/hash-verified diagnostics across restart
are required. Cookie/token values stay in memory; evidence stores hashes/identity facts only.
Cleanup stops peers before exact installation-label engine removal and project
removal. Current inventory cannot prove future absence of unknown delayed creates.
No browser, registry pull, architecture matrix, abuse/soak or release claim follows.
upgrade.ts takes the same six images and BEETLE_UPGRADE_FROM_COMPOSE (the latest published
release's docker-compose.yml): it installs that release, runs a suite, prepares the upgrade to
the candidate, rolls it back and serves the previous release from its own file, runs that
release's own `setup upgrade status` (`none`), `setup upgrade` (`unchanged`) and a `setup origin`
round trip to `localhost` and back (restored-setup.ts: no newer receipt is left for its readers),
prepares again, checks the fenced release (old run readable, new run refused with
`upgrade_pending`), activates in the app, runs again, then restarts so setup records the
host activation. CI runs it on both architectures after smoke.ts.
Reads follow the app's busy-read rule (web/src/app/queries.ts): a GET refused with a
retryable 503 storage_unavailable/capacity_unavailable (two large metadata reads at once, e.g.
during a finished run's ingest) is read again for up to 5 s, the metadata watchdog bound;
mutations are never repeated. A failing smoke, upgrade or source-active phase writes
failure-evidence.json before teardown: phase, error, the last 64 public exchanges (time,
method, redacted route, status, ApiError code; no headers, cookies, tokens or bodies),
backend/agent health and readiness as served, docker stats and runner load, plus each
container's inspect and timestamped log tail (upgrade.ts captures before the previous file's
`down`, which shares the project). On CI failure failure-logs.ts prints them; inspect
environment and mounts are never printed, and a passed root prints one line, not its logs.
After activation each pass settles and checks the copy release of both runs, including the one
finished on the previous release (decision 057, ../copy-release/settle.ts, up to about 100 s).
