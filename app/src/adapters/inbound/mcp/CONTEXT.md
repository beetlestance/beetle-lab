# MCP server (decision 080)

`registerMcp(server, { externalOrigin, relay, resourceMetadata })` serves `POST /mcp`: the Model Context Protocol, tools only, without
sessions or streams. It is a client of the public API and nothing else.

- `index.ts`: transport. Refuses another Origin and a missing bearer (401 naming the sign-in metadata, decision 082), then asks `getAccessMe` before the body is read;
  the API's refusal (bearer, Host, rate limit) becomes this request's.
- `in-process.ts`: a `fetch` over `server.inject`, so every HTTP hook runs. It forwards the request's `Authorization`,
  `Host`, `Origin`, `X-Beetle-Client`, forwarder headers and peer address, adds the mark that lets the API take a connection's access token, and reaches only `/api/v2/`.
- `waiting.ts`: at most 4 waiting calls per token digest. A wait also ends when the client disconnects.
- `protocol.ts`: JSON-RPC for revision 2026-07-28 and the earlier `initialize` handshake.
- `tools/`: one thin adapter and schema per tool, over `@beetle/contracts/api/caller`. No tool adds an agent: the
  reply holds its join token.

`set_capacity` runs `applyCapacity` from the caller, the Settings page's own steps: agent pool if the values do not
fit it, then the shared pool. Each step audits itself, so both directions are recorded by the API.

Rules: no permission decision (hiding tools the token lacks the permission for is convenience; unknown is shown), no credential of its own,
no cookie, no import outside this folder, the API contracts, the caller and Fastify's types (`check:architecture`).
A tool that needs something the API cannot do adds it to the API first. A changing tool requires the
caller's `requestId` and never makes one. Replies are bounded, never cut silently, and marked as data.
The frontend nginx proxies `/mcp` like `/api/v2/`, and the upgrade fence lets it through because each API call
it makes is gated.
