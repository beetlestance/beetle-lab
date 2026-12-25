# OIDC sign-in

With `BEETLE_ACCESS=network`, people sign in through an OpenID Connect provider
([decision 058](../../decisions.md#058-network-access-requires-openid-connect-sign-in-as-the-owner), amended by
[077](../../decisions.md#077-many-users-per-workspace-roles-per-user-tokens-and-registered-machine-identities): anyone the
provider admits, with roles); loopback access keeps automatic access as one implicit Owner. The session itself (cookie, CSRF, lifetime, CAS persistence) is the
[administrator session](storage.md#administrator-session); this page covers what OIDC adds.

## Configuration

`app/src/bootstrap/oidc-configuration.ts` reads `BEETLE_OIDC_*` for an online backend only (the
offline installer and recovery skip it). An empty value counts as unset. A refusal exits with
`configuration` and one fixed hint per reason, never the value: `required`, `not_network`,
`origin` (not HTTPS), `issuer`, `client_id`, `client_secret` (neither or both, or the file is not
a regular non-link file of at most 1 KiB), `owner_email`, `backchannel`, `api_audience` (`BEETLE_OIDC_API_AUDIENCE`: optional, at most 256 printable characters, never the client ID). `BackendApplication`
refuses `network` without OIDC and OIDC without `network`; the historical view refuses OIDC.

## Routes

| Route                            | Behaviour                                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------- |
| `GET /api/v2/auth/oidc`          | `getOidcSignIn`, public: `{provider, sessionHours: 8, owned}`; `404 not_found` without OIDC |
| `GET /api/v2/auth/oidc/start`    | navigation: `return_to`, optional `prompt=login`; `303` to the provider                     |
| `GET /api/v2/auth/oidc/callback` | navigation: `303` to `return_to` with the session cookie set                                |

Start and callback are redirects, outside the JSON operation catalogue. Both check the exact
configured Host (`403 forbidden` otherwise), refuse URLs over 8 KiB, and send `no-store` and
`Referrer-Policy: no-referrer`. A failure is `303` to `/?sign_in=<reason>&return_to=<path>`:

| Reason             | Cause                                                                                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `busy`             | over 10 starts in 60 s (global: behind the proxy every peer is one), 1,024 pending logins, or an owner or session write in progress |
| `unavailable`      | discovery failed at start, or the owner or session store did not answer                                                             |
| `expired`          | no, a doubled or an unknown login cookie, a wrong state, or over 5 min                                                              |
| `failed`           | the code exchange, PKCE, nonce, issuer, audience, signature, expiry or subject check                                                |
| `email_unverified` | an unclaimed installation and `email_verified` is not `true`                                                                        |
| `not_owner`        | the owner claim is held by another issuer and subject (a user whose email matches is still a normal user)                           |
| `disabled`         | an Owner or Admin disabled this user                                                                                                |

`return_to` must be a same-origin path that is not under `/api/`, without `//`, backslashes or
control characters; anything else becomes `/`. With OIDC, protected routes and
`POST /auth/local` answer `401 sign_in_required`, pairing is `403 forbidden`, and
`getBrowserSession` reports `accessMode: oidc` with `account {name, email}`; `getAccessMe` reports the caller's roles.

## Login state

`openid-client` 6 (`oidc-client.ts`): discovery is lazy, retried after a failure, with an 8 s
timeout and 30 s clock tolerance; the code flow uses PKCE S256, state and nonce, scope
`openid email profile`, and userinfo only for a missing name. `BEETLE_OIDC_BACKCHANNEL_ORIGIN`
rewrites the backend's requests to the issuer's origin and refuses redirects. Pending logins
(`oidc-login.ts`) live in memory, at most 1,024, for 5 minutes, keyed by the
`__Host-beetle_oidc` cookie (Secure, HttpOnly, SameSite=Lax, Path=/); a callback takes its login
once, and restart forgets them.

## Users, owner and roles

[Decision 077](../../decisions.md#077-many-users-per-workspace-roles-per-user-tokens-and-registered-machine-identities)
replaces the `oidc_owner` row (migration 052, left unused) with `access_users` (migration 061; the PostgreSQL
baseline mirrors it, domain (a)). Anyone the provider admits and who passes the checks above gets a user row on first
sign-in, keyed by issuer and `sub`; email and name are refreshed on each sign-in and are display only. A user's
installation role is `owner`, `admin` or `none`; roles on one workspace
(`viewer`, `executor`, `editor`) are rows of `access_grants`, and roles on a whole organisation (those and `admin`) rows of
`access_organization_grants` (migration 076, [decision 100](../../decisions.md#100-roles-on-an-organisation)). The higher of
the two counts. A new user has neither.
Roles are read from the store on every request. The store's `access` operation family (`sqlite/access/`) is one
transaction per command, bounded in the metadata worker like the credential operations.

- Exactly one Owner (a unique partial index). The first claim needs `email_verified: true` and the email equal,
  ignoring case, to `BEETLE_OIDC_OWNER_EMAIL`; the claim is recorded in `access_settings`. Until then every other
  sign-in is a normal user.
- Changing `BEETLE_OIDC_OWNER_EMAIL` or the issuer makes the claim pending again; the next matching verified sign-in takes
  ownership and the previous Owner becomes an Admin (the operator's reset path). Ownership moves otherwise only by
  `transferOwnership`, called by the Owner.
- The Owner or an installation Admin can disable a user (sessions and tokens end at once) and make another user an installation Admin. Nobody
  can change the Owner but the Owner, and the last Owner cannot be demoted or disabled.
- An organisation's Admin lists, adds, changes and removes its members (`/organizations/{id}/members`), but not another
  Admin of it: only the Owner or an installation Admin gives or takes that role. Adding is by the email the last sign-in
  verified (`email_key`, A to Z folded), of the one enabled person who has it; any other case is `not_found`.
- A local installation that is switched to network access keeps its tokens: the implicit local owner (`beetle:local`)
  is replaced by the claimed Owner and its tokens move to them.
- Runs, suites, revisions, inputs and exports record the principal that created or started them in
  `access_attribution` (migration 062); the name is resolved on each read ("<who> via token <name>" for a token). A
  record without a row (older, loopback or system work) reads as the administrator. The audit list likewise shows
  current names, and a deleted entity by its id.
- A change the store does not audit itself gets its row just after it commits. If that row cannot be written, the
  answer is 503 `storage_unavailable` and the backend logs `audit_write_failed` with the operation, an error code and
  the request ID; repeats of one operation and code are counted into a line at most every 10 minutes.
- Entries older than `auditRetentionDays` are removed for good ([decision 101](../../decisions.md#101-how-long-the-audit-list-is-kept)):
  7 to 3650 days, 7 when absent. Only a browser session of the Owner or an installation Admin changes it; the route and
  the store refuse a bearer token. A token carries `session_made`, so no rule needs an old entry.

## Sessions

Each sign-in opens its own row in `access_sessions` (at most 20 per user; the oldest ends first), the cookie digest
scoped by `oidc <issuer> <client ID>` so a cookie from automatic access or from another provider never matches, 8 h
absolute. Logout ends that session only. Disabling a user deletes their sessions. CSRF is unchanged.

## Bearer tokens

`Authorization: Bearer` selects bearer and the cookie is never read. Two kinds are accepted, on the automation
surface only (reads of the workspace API plus start, cancel, compare and export; the table is
`contracts/src/api/permissions.ts`):

- A Lab token `blt_` + 43 characters (a migrated installation token has no prefix): SHA-256 compared in constant time,
  expiry and revocation checked, `last_used_at` touched at most once a minute. A token acts with its owner's current roles.
- A provider-issued JWT (`machine-token.ts`). The signature is verified with the issuer's JWKS (found through
  discovery, cached 10 minutes, refetched at most every 30 s for an unknown `kid`); only RS256/384/512, PS256/384/512 and
  ES256/384/512 with a matching key type and curve; `crit` is refused; `iss` must equal the issuer, `exp` and `nbf` are
  checked with 30 s of skew, and `aud` must contain `BEETLE_OIDC_API_AUDIENCE`, which must be set on purpose and differ from the client ID (unset: provider bearer tokens are refused). Only an access token passes: a `typ` other than `JWT` or `at+jwt` (case-insensitive), or a `nonce`, `at_hash` or logout `events` claim, is refused. The identity is issuer and `sub`. A `sub` of a
  signed-in user acts as that user (`idp_token`). Otherwise a registered, enabled service account (matched by `sub` alone; the client id is a label, since any token of that client carries it) acts with its grants; an unregistered identity gets `403 forbidden` and is kept in
  `access_seen_machines` (at most 100, one write a minute per subject) for the Owner or Admin to register. A key-set fetch that fails is not retried for 30 s.

An invalid, expired or revoked token is `401 token_invalid`. A Lab token is one indexed lookup and is never limited. Provider-token checks cost a signature check, so failures (a bad or malformed provider-shaped value, and a valid but unregistered provider token) are counted per client address: at 60 in a minute that address gets `429 rate_limited` for provider tokens and malformed values until the minute ends, while every other client, every Lab token and every provider token already verified for that address (remembered until its `exp`) is unaffected. The same bad token five times in a minute is refused without a signature check from any address. The client address is the one the backend can trust: behind the bundled proxy, the proxy's own `X-Beetle-Client` (set from its socket, replacing any client value; `X-Forwarded-For` is never read); on any other listener, the TCP peer. Another proxy in front of the bundled one makes its clients share that proxy's address for this limit. A run event stream's 15 s re-check is never counted or refused by it.

An open event stream re-runs the guard every 15 s and closes when the role, token, session or user no longer allows it.

Keycloak: a client with service accounts enabled gets machine tokens by client credentials, but its access token only
carries `aud` of the API audience when the client has an audience mapper (client scopes, dedicated scope, "Audience",
included client audience set to `BEETLE_OIDC_API_AUDIENCE`, add to access token). Other providers: configure the
audience the same way, or set `BEETLE_OIDC_API_AUDIENCE` to what they issue. The audience must not be the web client's ID, or ID tokens would qualify.

## Anchors

| Code                                                     | Reviewed       |
| -------------------------------------------------------- | -------------- |
| `app/src/bootstrap/oidc-configuration.ts`                | `c735384c19fd` |
| `app/src/adapters/inbound/http/session/oidc-login.ts`    | `ea799f849eeb` |
| `app/src/adapters/inbound/http/session/user-sessions.ts` | `4fe3b18762f1` |
| `app/src/adapters/inbound/http/access/machine-token.ts`  | `26b7348b5c9a` |
| `app/src/adapters/inbound/http/access/authenticate.ts`   | `787987a74583` |
| `app/src/adapters/outbound/sqlite/access/principals.ts`  | `0a17b30456c7` |
| `app/src/adapters/outbound/sqlite/migration061.ts`       | `4b71b2d8b4dc` |
