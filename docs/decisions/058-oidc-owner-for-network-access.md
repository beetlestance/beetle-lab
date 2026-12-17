# Decision 058: Network access requires OpenID Connect sign-in as the owner

Status: accepted on 17 December 2026. Supersedes the authentication part of
[decision 032](032-private-network-access.md) and amends
[decision 015](015-automatic-local-access.md) for network access.
Behaviour: [OIDC sign-in](../system/contracts/oidc-sign-in.md).

## Decision

An installation with `BEETLE_ACCESS=network` admits a browser only after an OpenID Connect
sign-in as its one owner. Loopback access keeps automatic access (decision 015) unchanged.

- Network access needs `BEETLE_OIDC_ISSUER` (HTTPS), `BEETLE_OIDC_CLIENT_ID`, exactly one of
  `BEETLE_OIDC_CLIENT_SECRET` and `BEETLE_OIDC_CLIENT_SECRET_FILE`, and
  `BEETLE_OIDC_OWNER_EMAIL`. The backend refuses to start without them (`required`), and loopback
  access refuses any of them (`not_network`). `BEETLE_OIDC_BACKCHANNEL_ORIGIN` optionally carries
  the backend's own requests to the issuer's origin over a private address.
- The flow is the authorization code flow of a confidential client with PKCE (S256), state and
  nonce, scope `openid email profile`. The login state lives in memory for 5 minutes behind a
  `__Host-` cookie; the global start rate is 10 a minute and at most 1,024 logins wait.
- The first sign-in claims the installation: the identity provider must assert
  `email_verified: true` for an email equal, ignoring case, to `BEETLE_OIDC_OWNER_EMAIL`. The
  claim records the issuer and subject in `oidc_owner` (migration 052). Later sign-ins are
  admitted by issuer and subject only; the email and name shown are refreshed.
- A changed issuer or owner email reopens the claim. This is the operator's reset path: an owner
  who lost their account is replaced by changing the configuration, not by editing the database.
- One live session: a new sign-in replaces the stored session (decision 015's single row), so a
  sign-in on a second browser ends the first. The session cookie, lifetime and CSRF are as before.
- Sessions are domain-separated by digest scope: the stored digest covers the issuer and client
  ID, so a cookie from automatic access or from another provider never matches.
- Failures return the browser to the UI with a fixed reason (`busy`, `unavailable`, `expired`,
  `failed`, `email_unverified`, `not_owner`) and never with provider text.
- Pairing stays as it is for loopback; in network access, the local exchange answers
  `sign_in_required` and pairing is refused.

## Why

Decision 032 made the private network the only access control, so anyone on a VPN, tailnet or
LAN was the administrator. An identity provider the operator already runs gives authentication
without Beetle Lab storing passwords. Keying the owner on issuer and subject, not email, keeps a
later email change at the provider from handing the installation to someone else.

## Alternatives

- Keep unauthenticated network access as an option: rejected by the owner; one variable should
  not silently expose an administrator.
- Add an `access` column to `local_browser_session`: rejected. The recovery-control database shares
  that table's shape; a digest scope separates sessions without a schema change there.
- Roles and viewers now: deferred to a later item.
- Store the identity provider's tokens: rejected. Only the owner identity is kept; the browser
  session is Beetle Lab's own.

## Consequences

A network installation needs an identity provider and a Compose overlay, `compose.oidc.yml`,
which gives setup and the backend egress to it. Configure OIDC before upgrading a network
installation: the new release refuses to start without it. Discovery is lazy, so a provider
outage blocks sign-in, not startup. Signing out ends the Beetle Lab session only, not the
provider's.

## Review triggers

Revisit for more than one person, viewers or roles, provider logout, or a public address.
