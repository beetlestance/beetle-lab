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

The port speaks TLS 1.3 only. Open it to your agent hosts and nothing else, with a firewall: the
backend limits how many unproven connections it holds, but anyone who can reach the port can use that
room up. Where Docker forwards the port through its own proxy (Docker Desktop, for one), every
connection seems to come from one address, so that limit is shared too.

A certificate of your own is optional: set `BEETLE_AGENT_LINK_TLS_CERT_FILE` and
`BEETLE_AGENT_LINK_TLS_KEY_FILE` to two files on the backend host, the key readable by user 1000. Agents pin
the certificate through their join token, so add them again after you change it.

To publish the port the backend joins one more network, which does not translate outbound addresses.
On Linux that leaves a backend with `BEETLE_BACKEND_INTERNAL_ONLY=true` no way out beyond name lookups
and the host itself; Docker Desktop translates the addresses anyway, so there it can reach outside.

## Make a read-only key for agents

An agent host only reads run inputs. Give it a key of its own that can do nothing else; never the
backend's key. For AWS S3, with your bucket and `BEETLE_S3_PREFIX` (drop `PREFIX/` if it is unset):

```json
{
  "Version": "2012-10-17",
  "Statement": [{ "Effect": "Allow", "Action": "s3:GetObject", "Resource": "arn:aws:s3:::BUCKET/PREFIX/inputs/*" }]
}
```

This key still reads the inputs of **every** workspace, and an agent can attract unlabelled runs from
every workspace by claiming more capacity than it has. Only add hosts you trust with both.

## Add an agent

1. In **Settings**, **Agents**, choose **Add agent**, name it and give it labels such as `eu`.
2. On the new host, put `compose.agent.yml` from the same release in an empty directory. Create
   `.env` beside it with the lines from the dialog, your `BEETLE_S3_*` values, and the agent's key as
   `BEETLE_AGENT_S3_ACCESS_KEY_ID` and `BEETLE_AGENT_S3_SECRET_ACCESS_KEY`.
3. Run `docker compose -f compose.agent.yml up -d`.

The join token works once, within one hour. The host must run the same engine images as the
backend. Released images match. If you built your installation from source, copy its agent,
installer and both engine images across with `docker save` and `docker load`, and set the
`BEETLE_*_IMAGE` variables to their names.

## Choose where tests run

Give a workspace or a suite a required label: its runs then go only to agents that carry it. When
both have one, the agent must carry both, so a suite can narrow the choice but never leave the
workspace's. With no label, a run goes to the least busy agent. One remote agent runs 16 at most.
Two runs never hit the same target at once, wherever they run.

Put the target where the chosen agent's engines can reach it.

## Drain, revoke and outages

- **Drain** stops new runs; current ones finish. Do this before updating an agent.
- **Revoke** disconnects an agent for good and closes its unfinished runs as errored. An engine
  already started on that host ends at its own time limit, and its copies of results are written off.
- A run whose agent keeps sending something the backend refuses stays unfinished and is retried; the
  backend log says `agent_item_refused`. Revoke the agent to close it.
- If a host goes offline, its run waits for it to return and then records what happened. Queued
  runs go to another matching agent, or wait.

## Update

Update the backend first. Then, for each agent: drain it, fetch the new release's
`compose.agent.yml`, run `docker compose -f compose.agent.yml up -d` and resume it.

Exports and live capacity changes run on the bundled agent only.
