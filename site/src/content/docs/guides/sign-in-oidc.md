---
title: Sign in with your identity provider
description: Network access requires OpenID Connect sign-in. Register a client, set a few variables in `.env`, then give people roles per workspace.
sidebar:
  order: 7.6
---

An installation opened over a network (`BEETLE_ACCESS=network`, see
[Open it over a private network](/guides/private-network/)) admits people who sign
in through an OpenID Connect identity provider you run or use, such as Keycloak, Authentik,
Google or Microsoft Entra ID. Whoever your provider admits can sign in; who gets in at all is
decided there (its invitations, groups and policies), and what they may do in Beetle Lab is
decided by [roles](#people-and-roles). A loopback installation still signs you in automatically and
needs none of this.

## Register a client

In your identity provider, create a **confidential** client (one with a secret) using the
authorization code flow:

- Redirect URI: `https://beetle.example.internal/api/v2/auth/oidc/callback`, with your own
  `BEETLE_ORIGIN` in place of the hostname.
- Scopes: `openid`, `email` and `profile`.
- PKCE with `S256` allowed or required.
- The provider must report `email_verified: true` for your account.

## Configure the installation

| Variable                         | Purpose                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------ |
| `BEETLE_OIDC_ISSUER`             | The issuer URL, starting with `https://`                                       |
| `BEETLE_OIDC_CLIENT_ID`          | The client ID                                                                  |
| `BEETLE_OIDC_CLIENT_SECRET`      | The client secret, or use the file form below                                  |
| `BEETLE_OIDC_CLIENT_SECRET_FILE` | Path inside the containers of a file holding only the secret                   |
| `BEETLE_OIDC_OWNER_EMAIL`        | The owner's verified email, which claims the Owner role once                   |
| `BEETLE_OIDC_API_AUDIENCE`       | Optional: audience required of provider tokens for scripts; unset refuses them |
| `BEETLE_OIDC_BACKCHANNEL_ORIGIN` | Optional: where the backend reaches the issuer, if not at its own URL          |

Set exactly one of the two secret variables. A secret file must be a regular file of at most
1 KiB, not a link, owned by `1000:1000` with mode `0600`, mounted into both `setup` and
`backend` at the same path.

Set them in `.env` next to `docker-compose.yml` (the commented block in `.env.example`), with
`BEETLE_BACKEND_INTERNAL_ONLY=false` so the backend can reach your provider:

```sh
BEETLE_ACCESS=network
BEETLE_ORIGIN=https://beetle.example.internal
BEETLE_OIDC_ISSUER=https://id.example.internal/realms/lab
BEETLE_OIDC_CLIENT_ID=beetle-lab
BEETLE_OIDC_CLIENT_SECRET_FILE=/run/secrets/beetle-oidc
BEETLE_OIDC_OWNER_EMAIL=owner@example.internal
BEETLE_BACKEND_INTERNAL_ONLY=false
```

Then run `docker compose up -d`.

If the provider's public address is not reachable from the server, for example because it
resolves to a public load balancer, set `BEETLE_OIDC_BACKCHANNEL_ORIGIN` to an origin the
backend can reach, such as `https://keycloak.internal:8443`. Only the backend's own requests
to the issuer's origin go there; the browser still uses the issuer URL, and redirects are
refused.

## Sign in

Open the address. The UI shows **Sign in with** your provider; after you sign in there, it
returns to the page you asked for. **Use another account** asks the provider to show its login
form again.

The first sign-in whose verified email equals `BEETLE_OIDC_OWNER_EMAIL` (ignoring case) claims
the **Owner** role, once. Everyone else who signs in becomes a user with no access yet. The
installation recognises people by their provider account, not by their email, so changing your
email at the provider keeps you signed in and gives nobody else your access.

- A session lasts 8 hours, then you sign in again.
- Each sign-in has its own session; a disabled user's sessions end at once.
- **Sign out** ends the Beetle Lab session, not your session at the provider.

## Why sign-in failed

The UI names the reason; the provider's own messages are never shown.

| Message                                | What to do                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Too many sign-ins at once              | More than 10 sign-ins started in a minute. Wait a minute and try again                                                                                        |
| The identity provider is not answering | The backend could not reach the provider, or could not save the sign-in. Check `BEETLE_BACKEND_INTERNAL_ONLY=false`, DNS and `BEETLE_OIDC_BACKCHANNEL_ORIGIN` |
| The sign-in expired                    | More than 5 minutes passed, or the browser lost the sign-in cookie. Start again                                                                               |
| The sign-in could not be verified      | The provider's answer did not check out, or its token endpoint did not answer. Check the client ID, secret, redirect URI and the server's clock               |
| Your email is not verified             | Verify your email at the provider, or have its administrator mark it verified                                                                                 |
| This account cannot open Beetle Lab    | The Owner role is held by another provider account                                                                                                            |
| This account is disabled               | An owner or admin disabled it. Ask them                                                                                                                       |

## People and roles

Signing in gives no access. Until someone gives them a role, a new person sees no organisation and no workspace.

| Role     | Held on                   | What it can do                                                                                   |
| -------- | ------------------------- | ------------------------------------------------------------------------------------------------ |
| Viewer   | Organisation or workspace | Read suites, inputs, runs and results                                                            |
| Executor | Organisation or workspace | Viewer, and start, cancel, repeat and export runs, and connect a personal agent                  |
| Editor   | Organisation or workspace | Executor, and change suites, inputs, folders, notes and pins                                     |
| Admin    | Organisation              | Editor, and delete runs and manage its members, workspaces, environments, secrets and settings   |
| Admin    | Installation              | Everything in every organisation, and users, service accounts, shared agents, upgrades and audit |
| Owner    | Installation              | The same, and the only one who can transfer ownership. There is exactly one                      |

A role on an organisation holds in every workspace of it, also in ones made later. A role on a single workspace can only
add to it: the higher of the two counts.

- **Members** of an organisation (a button under its workspaces) is where its Admins add people, choose their role, or
  give roles on chosen workspaces only. They add someone by the exact email that person signs in with, after a first
  sign-in. Beetle Lab sends no invitations: who may sign in is decided at your identity provider.
- **Settings > Users** lists everyone who signed in, for the Owner and installation Admins. **No access yet** marks who
  is waiting, and **Give access** gives a role on an organisation. It also disables people, makes installation Admins
  and moves ownership.
- Only the Owner or an installation Admin makes someone Admin of an organisation, or takes that away.
- An organisation's Admin does not change how much of the shared capacity it may use, nor its address.
- **Settings > Audit** lists who changed what in the last 7 days, or as long as **Keep audit entries for** says. A role change applies on the person's next request.

### Tokens for scripts

Every user can create tokens under **Profile > My tokens**: a name and an expiry (90 days by
default, 365 at most). A token is shown once, starts with `blt_`, can be revoked, and can do only
what you tick among its [permissions](/guides/automation/#permissions) and what your role allows.
It loses power when its owner's role drops and stops when the user is disabled.
The Owner and installation Admins can see and revoke every token. The single installation token of earlier
releases became a token of the Owner. An AI agent can also
[sign in through the browser](/guides/connect-an-agent/#sign-in-through-the-browser), with no
token file.

When a loopback installation moves to sign-in, its tokens move to the Owner but keep only Read and
Run tests: anyone on that machine could have made them. Create a new token if you need it.

### Service accounts (machine identities)

Beetle Lab does not issue tokens for machines; your provider does. Create a client with service
accounts enabled (in Keycloak, "Client authentication" on and "Service accounts roles" on), add an
audience mapper so its access token carries `BEETLE_OIDC_API_AUDIENCE`, a value of your choosing that is not the web client's ID (Keycloak: the client's
dedicated scope, "Add mapper", "Audience", included client audience, add to access token), then
register it under **Settings > Service accounts** by its subject (the `sub` of its service-account user; the list of "seen" tokens shows it after one refused call) and give it Viewer, Executor or
Editor under an organisation's **Members**. A machine can never be an Admin, mint tokens or manage access. It runs a
protected environment only where the Owner or an installation Admin [allows that environment](/guides/run-from-ci/). Until
it is registered, its token is refused and appears under "seen" so you can register it.

```sh
TOKEN=$(curl -s -d grant_type=client_credentials -d client_id=ci -d client_secret="$SECRET" \
  https://id.example.internal/realms/lab/protocol/openid-connect/token | jq -r .access_token)
curl -H "Authorization: Bearer $TOKEN" "$BEETLE_ORIGIN/api/v2/organizations?limit=10"
```

## Change the owner

The Owner can transfer ownership to another user in **Settings > Users**. After losing the
Owner's account, change `BEETLE_OIDC_OWNER_EMAIL` (or `BEETLE_OIDC_ISSUER`) and restart. The next
sign-in with a verified email equal to the new value takes the Owner role; the previous Owner
becomes an Admin.

## Startup refusals

The backend refuses to start with a fixed reason and a hint, never the value:

| Reason          | Meaning                                                                             |
| --------------- | ----------------------------------------------------------------------------------- |
| `required`      | `BEETLE_ACCESS=network` without the OIDC variables                                  |
| `not_network`   | An OIDC variable is set on a loopback installation                                  |
| `origin`        | `BEETLE_ORIGIN` is not `https://`                                                   |
| `issuer`        | The issuer is not an `https://` URL                                                 |
| `client_id`     | The client ID is empty or not printable ASCII                                       |
| `client_secret` | Neither or both secret variables, or the file is unreadable, a link or too big      |
| `owner_email`   | The owner email is not an email address                                             |
| `backchannel`   | The backchannel is not a bare `http://` or `https://` origin                        |
| `api_audience`  | `BEETLE_OIDC_API_AUDIENCE` is too long, not printable ASCII or equals the client ID |
