# OAuth for MCP (decision 082)

`registerOAuth` makes Lab the authorization server of its own `/mcp`: protected resource and server metadata, client
registration, `/oauth/authorize`, `/oauth/token`, and the consent page's two API operations.

- Endpoints a client calls are on the MCP origin; `authorize` and the consent page are on the external origin. Both are
  configured (`BEETLE_MCP_ORIGIN`, `BEETLE_ORIGIN`); no address is read from a request.
- Public clients, code flow, S256 only; redirect addresses on loopback only (`redirects.ts`).
- Waiting requests and codes are in memory (`pending.ts`), bounded, 10 minutes and 60 seconds.
- A connection is a row of `access_tokens` with a client: the same lists, revocation, roles and audit as a token. Its
  access token (1 hour) is taken by the API only with the MCP server's in-process mark (`access/relay.ts`).
- Refresh tokens rotate; a used one revokes the connection. Only digests are stored.
