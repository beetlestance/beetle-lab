# Architecture: modules and build ownership

The layer layout, named owners and allowed dependency edges. Size and
responsibility gates are in [conventions](conventions.md); each module's own
`CONTEXT.md` describes its internals, and cross-module behaviour is in
[system contracts](../system/contracts/README.md). Create a module when its first
behaviour and tests land, never as an empty placeholder.

## Top-level layout

```text
app/src/
  domain/                    # Pure types, transitions and outcome rules
  application/               # One use case per module
  ports/                     # Metadata, artifacts, agent, clock, identity
  adapters/inbound/http/     # Fastify resource plugins and session handling
  adapters/outbound/sqlite/  # Storage worker, transactions and query owners
  adapters/outbound/files/   # Artifact staging/publication/reads
  adapters/outbound/object-store/ # S3 publication over local staging (not wired)
  adapters/outbound/runner/  # Private agent client and replay ingestion
  bootstrap/                 # API entrypoints and dependency wiring
agent/src/
  admission/                 # Capacity, reservation and exclusivity rules
  supervisor/                # Attempt lifecycle, cancel and reconciliation
  engine-provider/           # The provider port, installed limits and provider selection (decision 061)
  backends/docker/           # The `docker` provider: approved runtime creation/inspection/termination
  journal/                   # Independent agent SQLite journal owner
  <capability>/              # Output, cleanup, retirement and installation owners
  telemetry/                 # Resource collection and scoped sample mapping
  transport/                 # Runner API auth, schema validation and handlers
  bootstrap/
engines/k6/
  wrapper/                   # Protocol, staging and engine invocation
  compiler/                  # Pure config/data/scenario compilation
  runtime/                   # k6-only request execution/assertions/target sampling
  aggregation/               # Bounded metrics parsing and histograms
  export/                    # Standalone output using the same compiler
  test/
web/src/                     # Feature layout in web/src CONTEXT.md files
web/Dockerfile               # Static frontend and API proxy image; a docs stage builds site/
site/                        # User docs (Astro Starlight); own package.json and lockfile
contracts/
  runner/v1/                 # Language-neutral runner schemas
  api/v2/                    # Public API schemas and OpenAPI source
  engines/k6/v1/             # k6 configuration/result schemas
  fixtures/                  # Valid and invalid interoperability cases
  src/generated/             # Reproducible runner types/schemas/reference output
tools/                       # Small checks/build orchestration only
docs/
```

Use a single locked JS workspace for app, agent, web and contract tooling. Each
engine owns its build recipe; a future Rust/Python engine does not become a JS
workspace dependency. Build separate frontend, backend, agent and engine images.
The backend contains the API, no CLI client, UI/browser binary or k6.
The frontend contains static files and reverse-proxy configuration, no Node server.

## Named owners

| Responsibility                         | Initial owner                            | Reads/effects                                                     |
| -------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------- |
| Namespace/settings validation          | app/src/application/settings, namespaces | Scoped repositories; one effective-settings resolver              |
| Enqueue/cancel run                     | app/src/application/runs                 | Metadata port; explicit agent request/outbox                      |
| Access and tokens (decisions 059, 077) | app/src/adapters/inbound/http/access     | One permission per route; bearer reaches only its allow-list      |
| Validate outcome eligibility/close run | app/src/domain/runs                      | Engine result plus exit/seal evidence; no metric reinterpretation |
| Metadata transactions and pagination   | app/src/adapters/outbound/sqlite         | One worker connection owner; no engine launch                     |
| Artifact publication and retention     | app/src/adapters/outbound/files          | Bounded file I/O; no assertion interpretation                     |
| S3 artifact publication (not wired)    | app/src/adapters/outbound/object-store   | Local staging half; bounded signed HTTP; no SDK                   |
| Offer reconciliation and event ingest  | app/src/adapters/outbound/runner         | Agent API, cursor and generation validation                       |
| Reserve/release capacity               | agent/src/admission                      | Journal transaction, capability snapshot                          |
| Start/stop/recover attempt             | agent/src/supervisor                     | Backend, journal, protocol and resource collector                 |
| Docker policy/flags                    | agent/src/backends/docker                | Installed profile only; no browser-supplied options               |
| Scoped engine resource samples         | agent/src/telemetry                      | Runtime stats; no target-service interpretation                   |
| Compile suites and standalone scripts  | engines/k6/compiler                      | Immutable validated inputs; pure transformation                   |
| Execute HTTP and assertions            | engines/k6/runtime                       | k6 APIs; no application/agent imports                             |
| Aggregate raw metrics                  | engines/k6/aggregation                   | Bounded windows and histogram state                               |
| Render result/report                   | engines/k6/wrapper                       | Validated summary, redacted artifacts                             |
| Render charts and status               | web/features/runs                        | Generated API data only; bounded view state                       |

The supervisor coordinates several owners but does not implement their parsing,
SQL or report logic. A phase module returns a typed outcome and resource/progress
facts; it cannot launch sibling work outside admission. Modules do not discover
configuration or instantiate clients behind a use case's back.

## Allowed dependency edges

App inbound -> app application -> app domain/ports. App outbound implements ports;
bootstrap wires them. Agent transport -> admission/supervisor public entrypoints;
supervisor -> backend/journal/telemetry interfaces. Engines depend on their protocol
and pure compiler, never app or agent implementation. Web depends on generated API
contracts, owned features and presentation primitives.

The generated contract package has no runtime service dependency. Do not create a
catch-all shared package. Pure code is shared only when its meaning is actually
identical across owners, with direct tests; JSON lookalikes do not prove a shared
domain. Dependency/cycle checks use these edges and public entrypoints, not only
folder-name matching.

## Build and task scope

Compile app/agent TypeScript for Node separately from browser and k6 code. k6's
runtime has its own globals/type configuration; forbid accidental Node/browser
imports mechanically. Rebuild the standalone export from compiler sources rather
than storing an embedded second runtime string. Pin tools in the lockfile/build
recipes and prove generated output is unchanged on a clean build.

Feature tasks name owning modules and acceptance IDs. Examples: cancellation
changes supervisor/transition tests, not charts; a new assertion changes engine
schema/runtime/result fixtures, with generated client drift checked automatically.
A boundary change loads both owner specs; it is not a reason to read every engine.

## User docs site

`site/` builds the user pages in `site/src/content/docs/`. The frontend image builds it
in its `docs` stage and nginx serves it at `/docs/`; `csp-inline-hashes.mjs` gives each
page a hash-based CSP meta tag and writes the same hashes to `nginx/dist/docs-csp.conf`,
which nginx includes so the `/docs/` CSP header allows inline scripts only by hash. "Open the app" follows `DOCS_APP_URL` (default `/`, hidden
when set empty). A page with `installationNote: true` shows "Matches this installation"
under its lede only in the in-app build (`DOCS_BASE` unset). `site/src/pages/llms.txt.ts` publishes the page list for tools. The
public build lives in beetle-web, which builds `site/` at a pinned commit with
`DOCS_BASE=/lab/docs`. `check:site-docs` guards page
spacing, length, the docs skin tokens and contrast; `check:status-colours` keeps status
colours (app and docs) on the `--status-*` roles with distinct hues per skin, which axe
cannot see; `ci/accessibility` scans every page in both skins with axe.
