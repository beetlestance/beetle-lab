# Decision 035: A refusal names a loopback origin to a loopback peer only

Status: accepted. Recorded on 24 November 2026. Amends the error rule in
[public API](../system/contracts/public-api.md#errors) that configuration values never
appear in an error.

## Decision

A `403 forbidden` raised by the session guard's Host/Origin check (wrong Host, wrong or
foreign Origin, `Sec-Fetch-Site: cross-site`) may carry one extra field,
`allowedOrigin`, the configured browser origin. It is added only when all of these hold:

- The configured origin is a loopback origin (`localhost`, `127.0.0.0/8`, `[::1]`). An
  HTTPS origin on another host (network access, [decision 032](032-private-network-access.md))
  is never named.
- No forwarding header is present (`Forwarded`, `X-Forwarded-For`, `X-Forwarded-Host`,
  `X-Real-IP`, `Via`). These headers can only withhold the field, never grant it.
- The peer is loopback, decided from the listener, never from a request header:
  - **Direct listener** (`127.0.0.1` or `::1`, the executable and development): the TCP
    peer address must be in `127.0.0.0/8`, `::1` or IPv4-mapped `::ffff:127.x`.
  - **Container listener** (`0.0.0.0`, reserved for the private container network): the
    TCP peer is always the bundled frontend proxy, so its address says nothing about the
    browser. The topology decides instead. A loopback origin requires a loopback publish
    (decision 032: setup refuses a non-loopback bind without a non-loopback origin, and
    the rewrite and history Compose files publish on `127.0.0.1` only), so every browser
    that reaches the proxy is on the host's loopback.

Every other refusal (CSRF, pairing, malformed headers, read-only) stays bare. The
contract pattern admits loopback origins only, so neither the backend error mapper nor
the browser accepts any other value. The browser shows the address and an Open link on
the "Open Beetle from its own address" screen when the field is present.

## Why

The usual mistake is opening `localhost:4567` when the installation was set up for
`127.0.0.1:4567` (or the reverse). The bare refusal could only say "wrong address".
Naming the right one fixes that in one click.

Disclosure is safe under these conditions. A loopback origin holds only a loopback
host and a port, and a loopback peer already reaches that host. The field never
names a hostname, a LAN address or a public origin. A DNS-rebinding page that reaches
the listener through the browser also learns only the loopback origin. It still cannot
send the exact Host, and without a session it cannot pass CSRF.

Spoofing cannot widen it. A remote client controls its headers, not its TCP peer
address or the deployment topology, and every header it adds only removes the field.

## Alternatives

- Read the client address from `X-Forwarded-For` or a proxy header: rejected. On Docker's
  published ports nginx sees the bridge gateway, not `127.0.0.1`, so the proxy cannot
  tell either, and a header would add a trust path for no information.
- Name the origin to every peer: rejected. A network installation would reveal its
  hostname to anyone who reaches it by IP.
- Decide from the socket peer alone: rejected. Behind the bundled proxy no request is
  ever from loopback, so Compose users would never see the address.

## Consequences

Running the backend executable with `BEETLE_LISTEN_HOST=0.0.0.0` outside the container
network, which the development guide already reserves, would name the loopback origin to
LAN peers. That reveals only a loopback address and a port. A forwarder on the same host
(the Vite dev proxy, for example) is a loopback peer. A remote browser behind it sees the
loopback origin unless the forwarder adds a forwarding header.
