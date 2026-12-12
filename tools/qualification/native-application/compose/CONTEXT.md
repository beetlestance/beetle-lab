# Native default Compose qualification

Manual smoke.ts accepts FRONTEND BACKEND AGENT INSTALLER ENGINE EXPORT [CONTEXT].
Supplied local images are built once separately; this tool neither builds nor pulls.
All six revision labels must name the same commit; BEETLE_QUALIFICATION_REVISION
additionally binds CI to its expected checkout. Host/daemon/image architectures
must agree; BEETLE_QUALIFICATION_ARCHITECTURE binds the CI matrix. Fixed public
evidence is printed.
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
the candidate, checks the fenced release (old run readable, new run refused with
`upgrade_pending`), activates in the app, runs again, then restarts so setup records the
host activation. CI runs it on both architectures after smoke.ts.
On CI failure failure-logs.ts prints each saved container state and log tail; inspect
environment and mounts are never printed.
