# Remote agents composition

Reads the link settings and the installation's engine catalogue, and adds the release digests that the bundled agent, never a remote one, reported for those images, and gives each enrolled agent its own tunnel, runner gateway (polled over one kept connection, decision 103), capacity source and poller. `route` picks the gateway that holds a journal. Contract: docs/system/contracts/remote-agents.md (decision 078).
`upgrades.ts`, only with the link on the web address, takes the WebSocket upgrade of `/agent` from the public HTTP server, bounds the connections still waiting to finish a request, and raises the server's connection limit, keeping the old one for ordinary requests (decision 102).
`input-source.ts` reads published inputs through the input service (local disk or S3) for the files sent to agents, four at once, keeps those files in memory while they are sent, and holds an attempt back after a cut piece.
