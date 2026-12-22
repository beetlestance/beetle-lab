# Agent side of the link

Keeps the agent's identity (`link.json`), parks connections to the backend and splices each to the agent's loopback runner listener. Rotates the key and stops for good when revoked. Contract: docs/system/contracts/remote-agents.md (decision 078).
