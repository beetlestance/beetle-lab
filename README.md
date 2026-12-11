# Beetle Lab

**Self-hosted k6 performance testing with isolated execution, live metrics and results you can trust.**

[![CI](https://github.com/beetlestance/beetle-lab/actions/workflows/ci.yml/badge.svg?branch=rewrite%2Fintegration)](https://github.com/beetlestance/beetle-lab/actions/workflows/ci.yml?query=branch%3Arewrite%2Fintegration)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platforms](https://img.shields.io/badge/platforms-linux%2Famd64%20%7C%20linux%2Farm64-informational)

Beetle Lab is a workbench for HTTP load tests that runs entirely on your own machine or
server. You describe a test as a suite, run it, watch it live, and keep every result:
each run executes in its own resource-limited k6 container, every output is sealed with
SHA-256 digests, and any two runs of a suite can be compared side by side.

<p align="center">
  <a href=".github/media/beetle-lab-demo.mp4">
    <img src=".github/media/beetle-lab-demo.gif" alt="Beetle Lab demo: a live load test holding 1,200 requests a second, then two runs compared" width="800">
  </a>
  <br>
  <sub><a href=".github/media/beetle-lab-demo.mp4">Watch the full one-minute walkthrough (MP4, 1080p)</a>: authoring, a live run, the sealed result, comparison, search and the two skins.</sub>
</p>

## Why Beetle Lab

| | |
| --- | --- |
| **Isolated runs** | Each run gets its own k6 container with CPU, memory, process and output limits. A run that misbehaves cannot starve the others or the host. |
| **Live, then durable** | Watch request rate, latency and checks while a run executes. When it ends, results are sealed and verified before they are recorded. |
| **Honest results** | A result says what was measured and what was not. Sampled live data never stands in for whole-run figures; stopped runs keep only what was verified. |
| **Compare anything** | Recorded charts, endpoint tables and thresholds for any two runs, with exact revisions and inputs pinned. |
| **Built for teams of one, ready for automation** | A browser workbench for people, plus a public HTTP API, a CLI client and downloadable instructions for AI agents. |
| **Your data stays yours** | Suites, inputs, credentials and results live in one Docker volume on your host. |

## Features

- **Authoring:** organisations, workspaces and folders; suites with immutable revisions
  and full history; uploaded CSV/JSON inputs; file, inline and range datasets; secret
  binding references.
- **Load shapes:** virtual-user, arrival-rate (including `ramp-until`) and fixed-work
  executors, with thresholds on latency, failure rate and checks.
- **Execution:** queueing with visible position and capacity reasons, per-run budgets,
  organisation CPU and memory caps, cancellation and stop with retained observations.
- **Results:** live metrics, a whole-run recorded chart, endpoint breakdowns, target
  samples, downloadable reports and metrics CSV, and run notes and pins.
- **Exports:** a standalone k6 script for any revision, verified before download.
- **Operations:** retention rules with previews, cold backup and read-only historical
  restore, an offline upgrade with a sealed backup and rollback until activation, and
  private-network HTTPS access for a single administrator.

## Quick start

Requirements: Docker with Docker Compose, running Linux containers on amd64 or arm64
(Docker Engine on Linux, or Docker Desktop). No host Node.js is needed to run it.

```sh
git clone https://github.com/beetlestance/beetle-lab.git
cd beetle-lab
docker compose up --build -d
```

Open <http://127.0.0.1:4567>. Browser access on loopback is automatic. Stop with
`docker compose down`; your data stays in the Docker volume `beetle-lab-data` until you
remove it. To test a service running on your own machine, target
`http://host.docker.internal:PORT`.

Then follow [Run a first test](site/src/content/docs/start/first-test.md).

## Documentation

The user documentation ships inside the app at **`/docs`** and lives in
[`site/src/content/docs/`](site/src/content/docs/).

| Get started | Operate | Understand |
| --- | --- | --- |
| [Install](site/src/content/docs/start/install.md) | [Self-hosting and VPS](site/src/content/docs/guides/self-hosting.md) | [How it works](site/src/content/docs/concepts/how-it-works.mdx) |
| [First test](site/src/content/docs/start/first-test.md) | [Upgrade](site/src/content/docs/guides/upgrade.md) | [Runs](site/src/content/docs/concepts/runs.mdx) and [results](site/src/content/docs/concepts/results.md) |
| [Load shapes](site/src/content/docs/guides/load-shapes.mdx) | [Backup and restore](site/src/content/docs/guides/backup-and-restore.md) | [Retention](site/src/content/docs/concepts/retention.md) |
| [Automation and API](site/src/content/docs/guides/automation.md) | [Private network access](site/src/content/docs/guides/private-network.md) | [Security model](site/src/content/docs/concepts/security.md) |
| [AI agents](site/src/content/docs/guides/ai-agents.md) | [Troubleshooting](site/src/content/docs/reference/troubleshooting.md) | [Limits](site/src/content/docs/reference/limits.md) |

## Architecture

```text
Browser ── frontend (static UI, /docs, API proxy) ── backend (API, metadata, results)
                                                        │
                                                      agent (admission, Docker supervision)
                                                        │
                                              k6 engine container per run
```

Four images run under Docker Compose. Only the frontend listens on a host port,
loopback by default; the backend and agent are private. The agent is the only
component with Docker access. Details: [system overview](docs/system/overview.md).

## Security

Beetle Lab is a single-administrator tool. The agent and setup containers control the
Docker host through its socket, so treat an installation as trusted infrastructure: use
it only with administrators and test code you trust. It has no password; never expose
it to the internet. For remote use, forward the port over SSH or follow
[private network access](site/src/content/docs/guides/private-network.md). See the
[security model](site/src/content/docs/concepts/security.md).

## Development

Use Node.js 24.12 or later.

```sh
npm ci
npm run check     # types, format, lint, architecture, docs
npm test
npm run dev:web   # Vite development server for the frontend
```

Contributor documentation (contracts, decisions, plans and evidence) is in
[`docs/`](docs/README.md); it is internal and not served. Open work is tracked in the
[backlog](docs/plans/backlog.md).

## Project status

The current rewrite runs from source with Docker Compose. Release images are built and
qualified in CI but not yet published; the previously published
`ghcr.io/beetlestance/beetle-lab:latest` image is the retired single-container
application and is not supported. Additional engines, test generation and multi-user
access are planned.

## License

[MIT](LICENSE). Bundled dependencies keep their own licenses. Forks are asked to keep the
attribution: *Based on Beetle Lab by Beetlestance.*
