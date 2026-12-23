# Remote agent setup

`compose.agent.yml`'s setup service: download missing images (before joining: the backend drops an unproven connection after 10 s; SIGINT and SIGTERM stop a download), enrol once, check the Docker host, refuse a host whose paths, names or engine images differ from the backend's catalogue, and write the agent configuration. Safe to rerun. Contract: docs/system/contracts/remote-agents.md (decision 078).
