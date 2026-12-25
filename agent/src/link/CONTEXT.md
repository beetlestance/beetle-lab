# Agent side of the link

Keeps the agent's identity (`link.json`), parks connections to the backend, over TCP or inside a WebSocket (`web.ts`, decision 102), and splices each to the agent's loopback runner listener. Rotates the key and stops for good when revoked. Contract: docs/system/contracts/remote-agents.md (decision 078).
