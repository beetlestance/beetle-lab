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

- You are the Owner or an installation Admin. To add only [your own machine](/guides/run-on/#personal-agents), being able to run tests is enough.
- The new host has Docker with Compose and can reach your backend. It needs no access to your
  S3 store, if you use one: the backend sends each run's input files.

## Let agents connect

Both ways below carry the same TLS 1.3 link, and the agent trusts only the backend key named in its join token. Set
one address in `.env`:

```sh
# .env: the web address (recommended). Then: docker compose up -d
BEETLE_AGENT_LINK_URL=https://lab.example.com/agent

# .env: or the agent port. Then: docker compose -f docker-compose.yml -f compose.agents.yml up -d
BEETLE_AGENT_LINK_URL=lab.example.com:4570
```

**On the web address**, one path serves every agent, so there is no extra port and no address per agent. Agent hosts
must be able to reach it: an installation that listens only on `127.0.0.1`, the default, needs
[network access](/guides/private-network/) first. A proxy or tunnel in front must pass WebSockets for `/agent`, keep
an idle one open for 90 seconds and ask for no sign-in of its own there. It sees only ciphertext, so the agent does
not check its certificate. `http://` works too, where there is no TLS in front.

**On its own port**, use `compose.agents.yml`, which comes with each release from 3.8.0. Download it beside
`docker-compose.yml`, from the release you have installed:

```sh
curl -fsSLO https://github.com/beetlestance/beetle-lab/releases/download/v3.23.3/compose.agents.yml
```

Open the port to your agent hosts and nothing else, with a firewall: anyone who can reach it can use up the room the
backend has for unproven connections. To publish it the backend joins one more network, which does not translate
outbound addresses. On Linux that leaves a backend with `BEETLE_BACKEND_INTERNAL_ONLY=true` no way out beyond name
lookups and the host itself; Docker Desktop translates the addresses anyway, so there it can reach outside.

A certificate of your own is optional: set `BEETLE_AGENT_LINK_TLS_CERT_FILE` and `BEETLE_AGENT_LINK_TLS_KEY_FILE` to
two files on the backend host, the key readable by user 1000. Agents pin it through their join token, so add them
again after you change it. It reaches the backend through `compose.agents.yml`, for the web address too.

### Move agents to the web address

Agents keep their keys and do not join again.

1. Set `BEETLE_AGENT_LINK_URL` to the web address and keep `compose.agents.yml` in the start command. The backend
   now serves both.
2. For each agent: drain it and wait for its runs, set `BEETLE_BACKEND` to the web address in the `.env` on its
   host, run `docker compose -f compose.agent.yml up -d` and resume it. The host needs the `compose.agent.yml` of
   the backend's release.
3. When no agent uses the port, start without the override and close the port. With a certificate of your own, keep
   the override, or the backend makes a new key and refuses every agent; `BEETLE_AGENT_LINK_BIND=127.0.0.1` stops
   publishing the port.

## Only add hosts you trust

An agent sees the input files of the runs it is given, and it can attract unlabelled runs from every
workspace by claiming more capacity than it has.

## Add an agent

1. In **Settings**, **Agents**, choose **Add agent**, name it and give it labels such as `eu`.
2. On the new host, download `compose.agent.yml` from the same release into an empty directory:

   ```sh
   curl -fsSLO https://github.com/beetlestance/beetle-lab/releases/download/v3.23.3/compose.agent.yml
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

Whoever starts a run picks an agent, a label or the default, and a person can add an agent of their own. See
[Choose where a run goes](/guides/run-on/).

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
like one of these.

## Run sizes on agents of different sizes

A run is sized before its agent is chosen, from the suite's recent runs wherever they ran. Beetle never picks more than
the largest agent that may take this run can hold, going by your **Run on** choice, the workspace's label and each agent's
last reported capacity, offline agents included.

- CPU or memory you set on a run that no such agent can hold refuses the start, and names the largest size.
- A queued run that no agent can hold any more, after a label, agent or capacity change, says what it needs and what the
  largest agent has. It stays queued: cancel it, or connect, resume or relabel a larger agent.

An agent counts once it has reported its capacity. A run sized for a larger agent waits for it, so name an agent or a label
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
