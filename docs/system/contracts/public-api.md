# Public API

The public JSON API under `/api/v2` is the only backend boundary for the web app, scripts and CI with an access token, and agents following the embedded reference.
`contracts/src/api/` owns schemas, operation descriptors and the shared client; `app/src/adapters/inbound/http/` registers routes; SQLite metadata enforces scope and versions.

## Operation catalogue

- `apiOperations` (generated into `contracts/src/api/generated/operations.ts` from
  `contracts/api/v2/http-operations.json`) owns every JSON route, method, parameter, query,
  request, response and success status. `apiSchemas` and `apiMessageSchemas` own payload
  shapes. No second endpoint list exists.
- Registration (`api-route.ts`) throws for any descriptor whose `implementation` is not
  `implemented`; `app/test/bootstrap/route-catalogue.test.ts` checks every descriptor
  against the composed routes. All current descriptors are implemented.
- Byte routes for input chunks and input/artifact/export content use `apiBinaryOperations` outside the JSON catalogue.
- `/healthz` is private; `/health/ready` (no session, `no-store`) is 200 `ready` or 503 `not_ready` (`storage`, `upgrade_pending`, `storage_stalled`, `storage_low`: [storage](storage.md#retention-and-space), `object_store_unreachable`: [external stores](external-stores.md#failure-modes)). A run's events also stream as server-sent events ([run event stream](run-event-stream.md)); other reads are polled.

## Conventions

- Validators reject unknown fields, coercion and defaults; only canonical decimal `limit` strings convert (`page-query.ts`). JSON bodies: 1 MiB default, input controls 64 KiB, suite revisions 2 MiB.
- Lists take an opaque `cursor` and a required `limit` of 1 to 100. A cursor is a position bound to scope and query, never a capability.
- Mutations carry a caller-owned `requestId` and, where they change existing state, an
  `expectedVersion`. Receipt lookup precedes version and state checks: the same intent
  returns the original result; a changed intent conflicts across operation kinds. 202 means
  accepted, not finished; reads are authoritative.
- UUIDs compare without case and persist lowercase; names and cursors keep case.

### Errors

`ApiError` is `{code, message, retryable, requestId, fields}` with a fixed message per code
(`api-errors.ts`); raw exceptions, config and environment values never appear, except a Host/Origin `forbidden` may add `allowedOrigin`, a loopback origin, for a loopback peer ([decision 035](../../decisions.md#035-a-refusal-names-a-loopback-origin-to-a-loopback-peer-only)). Only `conflict` and
`protected_dependency` add a fixed `reason` (`active`, `pinned`, `pin_limit`, `cleanup_in_progress`; [run pinning](run-lifecycle.md#pinning); `unfinished`, `not_empty`; a refused `clearRunSetAside` adds `not_set_aside` or the failing check's `*_mismatch` reason, [set-aside clearing](set-aside.md#clearing)); Folder fields: [refusals](namespaces.md#mutation-refusals); namespace deletes add bounded `blockers` ([refusal detail](namespaces.md#refusal-detail)); input delete adds bounded `dependencies` ([input metadata](input-metadata.md)). `no-store`.

| Status        | Codes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400           | `malformed_request` (schema, framework parse, bad URL)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 401, 403      | `unpaired`; `sign_in_required` ([OIDC sign-in](oidc-sign-in.md)); `forbidden` (origin, host, CSRF)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 404           | `not_found`, including every wrong-scope lookup                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 409           | `conflict` (version or intent), `cursor_expired`, `protected_dependency`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 410, 413, 416 | `artifact_expired` (a raw k6 log past its window: [results](results.md#sealed-artefact-set)); `body_limit`; byte-range failure on content routes only (`invalid_value` body)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 422           | `invalid_value`, `search_too_broad`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 429, 500      | `rate_limited` (retryable); `internal_error`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 503           | `capacity_unavailable` (also low data-root space, refused before the body: [storage](storage.md#retention-and-space)), `storage_unavailable`, `search_indexing`, `upgrade_pending` (retryable; [upgrade](upgrade.md): refused before the body, nothing written), `storage_stalled` (retryable; new runs, exports, uploads and retention applies during a file stall, refused before the body, nothing written: [storage](storage.md#metadata-worker)); `storage_unavailable` also refuses new runs, exports and retention applies before the body while an external artefact store does not answer, and its artefact reads ([external stores](external-stores.md#failure-modes)) |

Creating a run returns 202 with `validationStatus: pending`. Semantic engine validation runs
under admission before target contact; a rejection becomes a durable run outcome, never a
later HTTP 422. Missing capacity or active isolation can hold the run in the queue. An initial note commits atomically ([authoring](authoring.md#run-notes)).
`retryRun` makes a new Run from an ended Run's recorded inputs, with the same admission and replay ([run retry](run-retry.md)).

## Authentication and authority

One administrator per installation; no accounts, roles or invitations. Network access signs that owner in through OpenID Connect ([OIDC sign-in](oidc-sign-in.md)). Organisation views are not access control.

- Sessions: `POST /auth/local` (automatic mode) or `POST /auth/pair` (paired
  mode, single-use 15 min startup token) issue an HttpOnly, SameSite Strict
  cookie with an 8 h lifetime; `GET /auth/session`, `POST /auth/logout`. See [historical sessions](recovery.md#fresh-historical-restore).
  Exchanges are limited to 5 per minute. Logout revokes durably before replying.
- Guard: exact canonical `Host`/`Origin` (loopback, or one HTTPS origin with decision 032
  network access), no forwarded trust or CORS, CSRF on every mutation. A GET never
  grants access. Credentials never enter URLs, `localStorage` or public metadata. Bootstrap supplies the guard to every
  protected route; byte routes run it before reading a body.
- Access ([decision 077](../../decisions.md#077-many-users-per-workspace-roles-per-user-tokens-and-registered-machine-identities)): every `/api/v2` route maps to one permission
  (`contracts/src/api/permissions.ts`; the backend refuses to start with an unmapped route and `npm run check:permissions` lists
  them). Roles, on an organisation or a workspace ([decision 100](../../decisions.md#100-roles-on-an-organisation)), come from the store on every request. No role in a workspace is `404 not_found`, too small a role is `403
forbidden`. Identity: the cookie session's user, or a bearer. `Authorization` means bearer only (the cookie is never read, no
  CSRF): a Lab token `blt_` + 43 characters (`POST /access/tokens`, shown once, 1 to 365 days, default 90; revoked with
  `DELETE /access/tokens/{id}`) or a provider-issued JWT of a registered machine identity or of a user, verified as in
  [OIDC sign-in](oidc-sign-in.md#bearer-tokens). What a bearer may ask for is listed one operation at a time in
  `contracts/src/api/token-operations.ts` ([decision 081](../../decisions.md#081-a-token-has-separate-permissions)):
  each operation belongs to one permission (`read`, `run`, `edit`, `settings`, `agents`) or to no token. A bearer needs
  the operation's permission and a role that allows it; a provider token has `read` and `run`. Anything unlisted is
  refused with 403 `forbidden` (a missing permission is named in the message); an invalid token is 401
  `token_invalid`; failures are limited to 60 a minute (`429`). `/access/*` holds users, settings, service accounts, seen machine
  identities, tokens and the audit list. Browser sign-in for MCP ([decision 082](../../decisions.md#082-browser-sign-in-for-mcp))
  adds `/oauth/authorize`, `/oauth/token`, `/oauth/register` and `/.well-known/oauth-*` outside `/api/v2`, and two
  session-only operations for its consent page, `POST /access/oauth-requests` and `.../decision`. A connection's access
  token (`bla_`) is taken only from the MCP server's own in-process calls. Workspace grants are under `/organizations/{o}/workspaces/{w}/access`. The legacy
  `/installation/automation-token` routes are gone.

## Automation

There is no command-line client ([decision 059](../../decisions.md#059-automation-is-http-only-with-one-owner-managed-token), amended by 077).
Scripts and agents call this API with a per-user token (or a provider token); `tools/release/api.sh` holds the
curl helpers the release smoke uses, reading the token from a header file. Recipes are in
the [automation guide](../../../site/src/content/docs/guides/automation.md).

## Embedded reference

The web app serves `/reference` and four public static downloads from
`web/src/app/reference-downloads.ts`: `public-api.json` (operations, binary operations,
messages, schemas; ≤ 2 MiB), `public-api.md`, `beetle-lab/SKILL.md` and `k6-config.json` (≤
256 KiB). They need no session, read no runtime configuration and are fixed per build; a bad
source aborts the build. Development serves only GET and HEAD (others 405) with `nosniff`.
The viewer resolves only bundled schema IDs, never fetches a `$ref`, caps the filter at 128
characters and shows at most 80 matches.

## Related

- [Result presentation](result-presentation.md), [Engine metadata](engine-metadata.md), [Active history](active-history.md), [Inputs](inputs.md), [Web UI](web-ui.md), [Run lifecycle](run-lifecycle.md), [Resources](resources.md)
- Decisions [007: admitted validation](../../decisions.md#007-preflight-before-enqueue-semantic-validation-under-admission), [015: automatic local access](../../decisions.md#015-automatic-administrator-browser-access), [021: bounded history search](../../decisions.md#021-bounded-trigram-history-search)

## Anchors

| Code                                          | Reviewed       |
| --------------------------------------------- | -------------- |
| `contracts/api/v2/`                           | `7f4ecd887957` |
| `contracts/src/api/client/`                   | `48ce1ec7202c` |
| `contracts/src/api/run-list.ts`               | `1c4b7b193309` |
| `app/src/adapters/inbound/http/api-errors.ts` | `b6efa8ff264b` |
| `app/src/adapters/inbound/http/session/`      | `ce46486ac8d7` |
