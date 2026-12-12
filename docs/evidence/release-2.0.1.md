# Published release 2.0.1

Beetle Lab 2.0.1, published on 11 December 2026 from `c02348dc`. Source CI run
48804957858 (`ci.yml`, push to main) passed and retained the images; Release run
48807105255 (`release.yml`) qualified, published and promoted them. Run numbers are
GitHub Actions runs in beetlestance/beetle-lab. Release:
<https://github.com/beetlestance/beetle-lab/releases/tag/v2.0.1>.

| Stage                      | Jobs                                                                                                            | Result |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- | ------ |
| Source profiles            | conformance, long-stream, repeated-memory, telemetry and storage stall (amd64); short-control (amd64 and arm64) | passed |
| Publication                | approval policy, publish to `ghcr.io/beetlestance/beetle-lab`                                                   | passed |
| Anonymous installation     | pull and packaged execution with an empty Docker configuration (amd64 and arm64)                                | passed |
| Promotion                  | `v2.0.1` as Latest; tags `2.0.1-<role>`, `2.0-<role>` and `latest-<role>`                                       | passed |
| Published-release profiles | kernel controls and active recovery (amd64 and arm64); cold recovery (amd64)                                    | passed |

After promotion, `2.0.1-`, `2.0-` and `latest-` tags for backend, frontend and agent
answered anonymous manifest requests with HTTP 200.

Not covered: source profiles other than short-control on arm64, and cold recovery on
arm64. The 2.0.1 `docker-compose.yml` asset was the source file, with builds; from 2.0.2
the release ships generated installation files without builds.
