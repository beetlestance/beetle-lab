# OAuth for MCP (decision 082)

`registerOAuth` makes Lab the authorization server of its own `/mcp`: protected resource and server metadata, client
registration, `/oauth/authorize`, `/oauth/token`, and the consent page's two API operations.

- Endpoints a client calls are on the MCP origin; `authorize` and the consent page are on the external origin. Both are
  configured (`BEETLE_MCP_ORIGIN`, `BEETLE_ORIGIN`); no address is read from a request.
- Public clients, code flow, S256 only; redirect addresses on loopback only (`redirects.ts`).
- Nothing is stored for a caller without a credential (`seal.ts`): the client id is the signed registration
  (`clients.ts`), and a waiting sign-in is a signed request the consent page sends back, good for 10 minutes. Codes (60
  seconds) and answered requests are in memory and bounded (`pending.ts`).
- Only an id signed before a restart is looked up in the store. Those lookups and token rotations run a few at a time
  (`gate.ts`), so that callers without a credential cannot fill the store's queue. The consent page does not wait.
- A connection is a row of `access_tokens` with a client: the same lists, revocation, roles and audit as a token. Its
  access token (1 hour) is taken by the API only with the MCP server's in-process mark (`access/relay.ts`).
- Refresh tokens rotate. The one just used gets the same pair again for 30 seconds (`rotations.ts`, in memory); after
  that it revokes the connection. Only digests are stored.
