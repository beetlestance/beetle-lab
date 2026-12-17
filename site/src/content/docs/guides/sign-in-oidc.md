---
title: Sign in with your identity provider
description: Network access requires OpenID Connect sign-in as the installation's owner. Register a client, set five variables and add the OIDC overlay.
sidebar:
  order: 7.6
---

An installation opened over a network (`BEETLE_ACCESS=network`, see
[Open it over a private network](/guides/private-network/)) admits only its owner, who signs
in through an OpenID Connect identity provider you run or use, such as Keycloak, Authentik,
Google or Microsoft Entra ID. A loopback installation still signs you in automatically and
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

| Variable                         | Purpose                                                               |
| -------------------------------- | --------------------------------------------------------------------- |
| `BEETLE_OIDC_ISSUER`             | The issuer URL, starting with `https://`                              |
| `BEETLE_OIDC_CLIENT_ID`          | The client ID                                                         |
| `BEETLE_OIDC_CLIENT_SECRET`      | The client secret, or use the file form below                         |
| `BEETLE_OIDC_CLIENT_SECRET_FILE` | Path inside the containers of a file holding only the secret          |
| `BEETLE_OIDC_OWNER_EMAIL`        | The owner's verified email, which claims the installation once        |
| `BEETLE_OIDC_BACKCHANNEL_ORIGIN` | Optional: where the backend reaches the issuer, if not at its own URL |

Set exactly one of the two secret variables. A secret file must be a regular file of at most
1 KiB, not a link, owned by `1000:1000` with mode `0600`, mounted into both `setup` and
`backend` at the same path.

Add the OIDC overlay to every Compose command. It gives the backend and setup a network with
egress to your provider, which the internal `control` network cannot reach:

```sh
export BEETLE_ACCESS=network
export BEETLE_ORIGIN=https://beetle.example.internal
export BEETLE_OIDC_ISSUER=https://id.example.internal/realms/lab
export BEETLE_OIDC_CLIENT_ID=beetle-lab
export BEETLE_OIDC_CLIENT_SECRET_FILE=/run/secrets/beetle-oidc
export BEETLE_OIDC_OWNER_EMAIL=owner@example.internal
docker compose -f docker-compose.yml -f compose.oidc.yml up -d
```

With the [store overlay](/guides/bring-your-own-stores/) too, pass all three files.

If the provider's public address is not reachable from the server, for example because it
resolves to a public load balancer, set `BEETLE_OIDC_BACKCHANNEL_ORIGIN` to an origin the
backend can reach, such as `https://keycloak.internal:8443`. Only the backend's own requests
to the issuer's origin go there; the browser still uses the issuer URL, and redirects are
refused.

## Sign in

Open the address. The UI shows **Sign in with** your provider; after you sign in there, it
returns to the page you asked for. **Use another account** asks the provider to show its login
form again.

The first sign-in claims the installation: your provider must report your email as verified,
and it must equal `BEETLE_OIDC_OWNER_EMAIL`, ignoring case. From then on the installation
recognises you by your provider account, not by your email, so changing your email at the
provider keeps you signed in and gives nobody else access.

- A session lasts 8 hours, then you sign in again.
- One browser at a time: signing in elsewhere ends the earlier session.
- **Sign out** ends the Beetle Lab session, not your session at the provider.

## Why sign-in failed

The UI names the reason; the provider's own messages are never shown.

| Message                                | What to do                                                                                                                                      |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Too many sign-ins at once              | More than 10 sign-ins started in a minute. Wait a minute and try again                                                                          |
| The identity provider is not answering | The backend could not reach the provider, or could not save the sign-in. Check the overlay, DNS and `BEETLE_OIDC_BACKCHANNEL_ORIGIN`            |
| The sign-in expired                    | More than 5 minutes passed, or the browser lost the sign-in cookie. Start again                                                                 |
| The sign-in could not be verified      | The provider's answer did not check out, or its token endpoint did not answer. Check the client ID, secret, redirect URI and the server's clock |
| Your email is not verified             | Verify your email at the provider, or have its administrator mark it verified                                                                   |
| This account cannot open Beetle Lab    | This account is not the installation's owner                                                                                                    |

## Change the owner

To hand the installation to another account, or after losing yours, change
`BEETLE_OIDC_OWNER_EMAIL` (or `BEETLE_OIDC_ISSUER`) and restart. The next sign-in with a verified
email equal to the new value claims the installation again. Nothing else changes.

## Startup refusals

The backend refuses to start with a fixed reason and a hint, never the value:

| Reason          | Meaning                                                                        |
| --------------- | ------------------------------------------------------------------------------ |
| `required`      | `BEETLE_ACCESS=network` without the OIDC variables                             |
| `not_network`   | An OIDC variable is set on a loopback installation                             |
| `origin`        | `BEETLE_ORIGIN` is not `https://`                                              |
| `issuer`        | The issuer is not an `https://` URL                                            |
| `client_id`     | The client ID is empty or not printable ASCII                                  |
| `client_secret` | Neither or both secret variables, or the file is unreadable, a link or too big |
| `owner_email`   | The owner email is not an email address                                        |
| `backchannel`   | The backchannel is not a bare `http://` or `https://` origin                   |
