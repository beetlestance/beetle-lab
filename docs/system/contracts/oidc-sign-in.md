# OIDC sign-in

With `BEETLE_ACCESS=network`, the one owner signs in through an OpenID Connect provider
([decision 058](../../decisions.md#058-network-access-requires-openid-connect-sign-in-as-the-owner)); loopback access keeps
automatic access. The session itself (cookie, CSRF, lifetime, CAS persistence) is the
[administrator session](storage.md#administrator-session); this page covers what OIDC adds.

## Configuration

`app/src/bootstrap/oidc-configuration.ts` reads `BEETLE_OIDC_*` for an online backend only (the
offline installer and recovery skip it). An empty value counts as unset. A refusal exits with
`configuration` and one fixed hint per reason, never the value: `required`, `not_network`,
`origin` (not HTTPS), `issuer`, `client_id`, `client_secret` (neither or both, or the file is not
a regular non-link file of at most 1 KiB), `owner_email`, `backchannel`. `BackendApplication`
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
| `not_owner`        | another owner email, or another issuer and subject than the claim                                                                   |

`return_to` must be a same-origin path that is not under `/api/`, without `//`, backslashes or
control characters; anything else becomes `/`. With OIDC, protected routes and
`POST /auth/local` answer `401 sign_in_required`, pairing is `403 forbidden`, and
`getBrowserSession` reports `accessMode: oidc` with `account {name, email}`.

## Login state

`openid-client` 6 (`oidc-client.ts`): discovery is lazy, retried after a failure, with an 8 s
timeout and 30 s clock tolerance; the code flow uses PKCE S256, state and nonce, scope
`openid email profile`, and userinfo only for a missing name. `BEETLE_OIDC_BACKCHANNEL_ORIGIN`
rewrites the backend's requests to the issuer's origin and refuses redirects. Pending logins
(`oidc-login.ts`) live in memory, at most 1,024, for 5 minutes, keyed by the
`__Host-beetle_oidc` cookie (Secure, HttpOnly, SameSite=Lax, Path=/); a callback takes its login
once, and restart forgets them.

## Owner record

`oidc_owner` (migration 052; the PostgreSQL baseline mirrors it, domain (a)) holds one row,
id 1: issuer (≤ 1024), subject (≤ 255), the owner email it was claimed with, the email and name
last shown, `claimed_at`, and a CAS `version`. Triggers require version 1 on insert, exactly
one more on update, refuse delete, and refuse writes inside retention and settlement frames.
The record is ≤ 6.5 KiB and worker messages ≤ 7 KiB; a malformed row reads as unavailable.

- The first claim needs `email_verified: true` and the email equal, ignoring case, to
  `BEETLE_OIDC_OWNER_EMAIL`.
- After that, the owner is the claim's issuer and subject; email and name are refreshed.
- A claim under another issuer or owner email than configured is reclaimable: changing either
  setting is the operator's reset path.

## Sessions

The stored cookie digest is scoped by `oidc <issuer> <client ID>`, so a cookie from automatic
access or from another provider never matches. A sign-in replaces the single stored session,
ending any other browser's. Logout ends the Beetle Lab session only.

## Anchors

| Code                                                  | Reviewed       |
| ----------------------------------------------------- | -------------- |
| `app/src/bootstrap/oidc-configuration.ts`             | `36eac1c6601e` |
| `app/src/adapters/inbound/http/session/oidc-login.ts` | `95437e505d05` |
| `app/src/adapters/inbound/http/session/oidc-owner.ts` | `7f3dc67ec019` |
| `app/src/adapters/outbound/sqlite/migration052.ts`    | `2a180fb2ee0a` |
