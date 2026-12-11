Beetle Lab follows [semantic versioning](https://semver.org/). Each release on GitHub
carries its section of this file, followed by the pull requests merged since the
previous release.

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
