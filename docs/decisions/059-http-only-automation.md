# Decision 059: Automation is HTTP only, with one owner-managed token

Status: accepted on 17 December 2026. Retires the container automation client
(`app/src/client/cli`, `automation.js`). Amends [decision 015](015-automatic-local-access.md)
and [decision 058](058-oidc-owner-for-network-access.md) with a second credential.
Behaviour: [public API](../system/contracts/public-api.md#automation).

## Decision

Scripts, CI and AI agents call the public HTTP API with `curl` and one **automation token**. There
is no Beetle Lab command-line client; the only commands left are host operations that change
files or images with the services stopped (install, upgrade, address, capacity raise, data and
store moves, reconcile, backup).

- One token per installation, in `automation_token` (migration 053; PostgreSQL baseline domain
  (a)). Only its SHA-256 digest (base64url, 43 characters) and creation time are stored. The token
  is 32 random bytes in base64url; `PUT /api/v2/installation/automation-token` returns it once.
- The token is managed only by the owner's browser session, cookie and CSRF:
  `GET` (configured and created time), `PUT` (create or replace; the old token stops at once)
  and `DELETE`. It works the same with automatic local access and with OIDC sign-in.
- A request with an `Authorization` header is a token request only: it never falls back to the
  cookie and needs no CSRF or `Origin` header; `Host` must still be the installation's own and a
  supplied `Origin` must match. The header must be `Bearer` and 43 base64url characters; the digest
  is compared in constant time. A wrong token is 401 `token_invalid`. Session exchanges with an
  `Authorization` header are refused.
- An explicit allow-list decides what a token may reach: every JSON `GET` except
  `getBrowserSession` and `getAutomationToken`, the artefact, export, input and event-stream byte
  reads, and five writes: `createRun`, `cancelRun`, `compareRuns`, `createExport` and
  `createRunExport`. Anything else, including any route added later, is 403 `forbidden`.
- Token writes are refused under the upgrade fence like other metadata writes.
- `POST /api/v2/installation/storage-check` times decision 042's probe as file commits (30 appends of 16 KiB with `fdatasync` on the
  data volume, 4 s budget, 100 ms p99 target) one at a time, with a 10 s reply limit. It is
  session-only: it writes to the shared disk and is an operator diagnostic, not a read. It writes
  no metadata, so the upgrade fence admits it.
- Capacity stays as it is over HTTP: `getInstallationCapacity` (public), `getInstallationStatus`
  (pool and limits, token-readable) and the live runtime pool control (session-only). The installed
  capacity raise is not exposed: it rewrites Compose capacity with cold-source leases and needs the
  backend and agent stopped, so no serving process may run it.
- `tools/release/api.sh` wraps curl for CI and the API smoke: the token travels only in a `0600`
  header file passed with `-H @file`, never on a command line or in output.

## Why

The CLI duplicated the HTTP client, its session file and CSRF exchange, and had to be run with
`docker run` from the backend image. A bearer token makes plain curl enough, and one allow-list
keeps automation away from settings, namespaces and the token itself. The decision mirrors the
Design project's HTTP-only automation (its decision 020).

## Alternatives

- Keep the CLI next to the token: rejected; two clients of one API drift.
- Per-scope or multiple tokens: deferred until there is more than one person (decision 058).
- Let the token author suites and inputs: rejected for now; authoring stays with the owner.
- Token-accessible storage check: rejected; it is a write to the data volume.

## Consequences

Pipelines that used `automation.js` move to curl or `api.sh`; the session file and `pair` flow for
automation are gone. AI agents author suites through a session on loopback, and only run them with
the token under OIDC. A leaked token can start runs within the installation's budgets until the
owner replaces or deletes it.

## Review triggers

Revisit for scoped or expiring tokens, more than one person, or a capacity raise that can run
while serving.
