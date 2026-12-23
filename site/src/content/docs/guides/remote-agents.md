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

- You are an Owner or Admin.
- The new host has Docker with Compose and can reach your backend. It needs no access to your
  S3 store, if you use one: the backend sends each run's input files.

## Let agents connect

Put the address the new host can reach into `.env`, then start with the override file:

```sh
# .env
BEETLE_AGENT_LINK_URL=lab.example.com:4570

docker compose -f docker-compose.yml -f compose.agents.yml up -d
```

`compose.agents.yml` comes with each release from 3.8.0. Download it beside `docker-compose.yml`, from the release
you have installed:

```sh
curl -fsSLO https://github.com/beetlestance/beetle-lab/releases/download/v3.8.0/compose.agents.yml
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

## Only add hosts you trust

An agent sees the input files of the runs it is given, and it can attract unlabelled runs from every
workspace by claiming more capacity than it has.

## Add an agent

1. In **Settings**, **Agents**, choose **Add agent**, name it and give it labels such as `eu`.
2. On the new host, download `compose.agent.yml` from the same release into an empty directory:

   ```sh
   curl -fsSLO https://github.com/beetlestance/beetle-lab/releases/download/v3.8.0/compose.agent.yml
   ```

   Create `.env` beside it with the lines from the dialog.

3. Run `docker compose -f compose.agent.yml up -d`.

The join token works once, within one hour. The host must run the same release as the backend, but it can be
a different kind of machine: an Apple Silicon Mac works with a backend on an Intel or AMD server.

If you built your installation from source, push its images to a registry both hosts can reach, set the
`BEETLE_*_IMAGE` variables to their names and restart the backend's agent. Without a registry, copy the agent, installer and both engine images
with `docker save` and `docker load`; that works only between hosts with the same processor type and Docker
image store.

If a cleanup on the host removes an engine image, runs sent there wait and say so. Run
`docker compose -f compose.agent.yml pull` on that host and they start. If you built the images from source, copy
them across again instead; a new build on that host would not match the backend.

## Input files

The backend sends a run's input files to the agent before the run starts, and only the ones the agent does
not have yet. The agent keeps a file for a day after it came, or until the runs waiting for it have
started. A slow or broken connection only delays the
start: the transfer goes on where it stopped. A run also waits while the agent's disk is too full to take
its files; the backend log then says `agent_disk_full`.

## Choose where tests run

Give a workspace or a suite a required label: its runs then go only to agents that carry it. When
both have one, the agent must carry both, so a suite can narrow the choice but never leave the
workspace's. With no label, a run goes to the least busy agent. One remote agent runs 16 at most.
Two runs never hit the same target at once, wherever they run.

Put the target where the chosen agent's engines can reach it.

## Compare runs from different hosts

Runs on different machines differ in CPU, in the network path to the target and in what else the machine is doing, so
compare runs from one agent when you can. Each run records its agent's name and the host's CPU count, memory,
architecture, operating system and Docker version when it starts. Renaming or revoking the agent later does not change
that record. A run from before Beetle Lab recorded this shows **Not recorded**; nothing is guessed. Run history names
the agent on each row when a remote agent is among the listed runs.

A comparison warns near the top when a run used another agent than the baseline (or, when the baseline has no record,
than the first run that has one), and then also about the target:

| Target address                                                                                                                          | What the warning says                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `localhost`, `127.0.0.1`, `host.docker.internal`, `gateway.docker.internal`, `.local`, or a name without a dot such as a container name | Each machine answers for itself, so the agents probably tested different services. |
| A private IP address, or a name ending `.internal`, `.lan`, `.corp`, `.svc` and the like                                                | It is one service only if both agents share that network.                          |

This is read from the saved address alone, without looking it up. No warning means only that the address does not look
like one of these. The rule that two runs never hit the same target at once compares addresses, so two agents also wait
for each other on `host.docker.internal`.

## Run sizes on agents of different sizes

A run is sized before its agent is chosen, from the suite's recent runs wherever they ran. Beetle never picks more than
the largest agent that may run the suite can hold, going by the required labels and each agent's last reported capacity,
offline agents included.

- CPU or memory you set on a run that no such agent can hold refuses the start, and names the largest size.
- A queued run that no agent can hold any more, after a label, agent or capacity change, says what it needs and what the
  largest agent has. It stays queued: cancel it, or connect, resume or relabel a larger agent.

An agent counts once it has reported its capacity. A run sized for a larger agent waits for it, so give a suite a label
when it must run on a particular machine.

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

If you switch Docker's image store on an agent's host, run `docker compose -f compose.agent.yml up -d` again
there.

Exports and live capacity changes run on the bundled agent only.
