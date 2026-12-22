---
title: Run tests from other hosts
description: Add remote agents so load engines run on other machines. Each agent dials your one backend over TLS, and labels choose where a suite runs.
sidebar:
  order: 7.7
---

One Beetle Lab backend can drive several agents, much as Jenkins or Woodpecker do. The agent
that comes with your installation keeps working as before. A remote agent is another Docker
host that runs load engines. It dials your backend, so it needs no inbound port.

## Before you start

- Your installation keeps its files in an [S3 store](/guides/bring-your-own-stores/). Remote
  engines read run inputs from it.
- You are an Owner or Admin.
- The new host has Docker with Compose and can reach your backend and your S3 store.

## Let agents connect

Put the address the new host can reach into `.env`, then start with the override file:

```sh
# .env
BEETLE_AGENT_LINK_URL=lab.example.com:4570

docker compose -f docker-compose.yml -f compose.agents.yml up -d
```

The port speaks TLS 1.3 only. Open it to your agent hosts and nothing else.

## Add an agent

1. In **Settings**, **Agents**, choose **Add agent**, name it and give it labels such as `eu`.
2. On the new host, put `compose.agent.yml` from the same release in an empty directory. Create
   `.env` beside it with the lines from the dialog and your `BEETLE_S3_*` and `AWS_*` values.
3. Run `docker compose -f compose.agent.yml up -d`.

The join token works once, within one hour. The host must run the same engine images as the
backend. Released images match. If you built your installation from source, copy its agent,
installer and both engine images across with `docker save` and `docker load`, and set the
`BEETLE_*_IMAGE` variables to their names.

## Choose where tests run

Give a workspace or a suite a required label: its runs then go only to agents that carry it. A
suite's label wins over the workspace's. With no label, a run goes to the least busy agent.
Two runs never hit the same target at once, wherever they run.

Put the target where the chosen agent's engines can reach it.

## Drain, revoke and outages

- **Drain** stops new runs; current ones finish. Do this before updating an agent.
- **Revoke** disconnects an agent for good and closes its unfinished runs as errored. An engine
  already started on that host ends at its own time limit.
- If a host goes offline, its run waits for it to return and then records what happened. Queued
  runs go to another matching agent, or wait.

## Update

Update the backend first. Then, for each agent: drain it, fetch the new release's
`compose.agent.yml`, run `docker compose -f compose.agent.yml up -d` and resume it.

Exports and live capacity changes run on the bundled agent only.
