# Beetle Lab

**Self-hosted k6 performance testing with isolated execution, live metrics and results you can trust.**

[![CI](https://github.com/beetlestance/beetle-lab/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/beetlestance/beetle-lab/actions/workflows/ci.yml?query=branch%3Amain)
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
</p>

## Why Beetle Lab

|                                                  |                                                                                                                                                      |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Isolated runs**                                | Each run gets its own k6 container with CPU, memory, process and output limits. A run that misbehaves cannot starve the others or the host.          |
| **Live, then durable**                           | Watch request rate, latency and checks while a run executes. When it ends, results are sealed and verified before they are recorded.                 |
| **Honest results**                               | A result says what was measured and what was not. Sampled live data never stands in for whole-run figures; stopped runs keep only what was verified. |
| **Compare anything**                             | Recorded charts, endpoint tables and thresholds for any two runs, with exact revisions and inputs pinned.                                            |
| **Built for teams of one, ready for automation** | A browser workbench for people, plus a public HTTP API, a CLI client and downloadable instructions for AI agents.                                    |
| **Your data stays yours**                        | Suites, inputs, credentials and results live in one Docker volume on your host.                                                                      |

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

You need Docker with Docker Compose, running Linux containers on amd64 or arm64, and at
least 4 CPUs and 1 GiB of memory for Docker. See the full
[requirements](https://www.beetlestance.com/lab/docs/start/install/#requirements).

```sh
git clone https://github.com/beetlestance/beetle-lab.git
cd beetle-lab
docker compose up --build -d
```

Open <http://127.0.0.1:4567>, then follow [Run a first test](https://www.beetlestance.com/lab/docs/start/first-test/).

## Documentation

The documentation is hosted at **[beetlestance.com/lab/docs](https://www.beetlestance.com/lab/docs/)** and also ships
inside every installation at `/docs`.

- **Get started:** [install](https://www.beetlestance.com/lab/docs/start/install/), [first test](https://www.beetlestance.com/lab/docs/start/first-test/),
  [load shapes](https://www.beetlestance.com/lab/docs/guides/load-shapes/), [automation and API](https://www.beetlestance.com/lab/docs/guides/automation/)
- **Operate:** [self-hosting](https://www.beetlestance.com/lab/docs/guides/self-hosting/), [upgrade](https://www.beetlestance.com/lab/docs/guides/upgrade/),
  [backup and restore](https://www.beetlestance.com/lab/docs/guides/backup-and-restore/),
  [troubleshooting](https://www.beetlestance.com/lab/docs/reference/troubleshooting/)
- **Understand:** [how it works](https://www.beetlestance.com/lab/docs/concepts/how-it-works/),
  [security model](https://www.beetlestance.com/lab/docs/concepts/security/), [limits](https://www.beetlestance.com/lab/docs/reference/limits/),
  [release notes](https://www.beetlestance.com/lab/docs/reference/release-notes/)

## Security

Beetle Lab is a single-administrator tool. The agent and setup containers control the
Docker host through its socket, so treat an installation as trusted infrastructure: use
it only with administrators and test code you trust. It has no password; never expose
it to the internet. For remote use, forward the port over SSH or follow
[private network access](https://www.beetlestance.com/lab/docs/guides/private-network/). See the
[security model](https://www.beetlestance.com/lab/docs/concepts/security/).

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

Beetle Lab 2.0 is a complete rewrite of 1.x; see the
[release notes](https://www.beetlestance.com/lab/docs/reference/release-notes/) for what changed and how to upgrade. The
1.x single-container image is retired. Additional engines, test generation and
multi-user access are planned.

## License

[MIT](LICENSE). Bundled dependencies keep their own licenses. Forks are asked to keep the
attribution: _Based on Beetle Lab by Beetlestance._
