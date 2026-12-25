# Agent link wire

What the backend and a remote agent agree on before HTTP: the two address forms, the splitting of large WebSocket writes, the join token, the public-key pin, the signed hello over the TLS exporter and one JSON line each way. Changing a frame changes `LINK_VERSION`. Contract: docs/system/contracts/remote-agents.md (decision 078).
