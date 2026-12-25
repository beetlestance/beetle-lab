---
title: Choose where a run goes
description: Pick the agent when you start a run, require a label for a workspace, and add a personal agent to test a build on your own machine.
sidebar:
  order: 7.75
---

With [more than one agent](/guides/remote-agents/), each run goes to one of them. This page is about which.

When you start a run, **Run on** names where it goes:

| Run on      | The run goes to                                                              |
| ----------- | ---------------------------------------------------------------------------- |
| The default | The agents the suite's required label names, or any shared agent without one |
| Any agent   | Whichever shared agent is least busy, whatever the suite's label             |
| A label     | A shared agent that carries it                                               |
| One agent   | That agent only: a shared one, or one of [your own](#personal-agents)        |

The app remembers your last choice for each suite, in that browser. A retry keeps the original run's choice. In the
API it is `runOn` on `createRun`, and `listRunAgents` lists what can be named; over MCP it is `runOn` on `start_run`,
with `list_run_agents`.

A **required label** on a workspace or a suite works differently at each level:

- On a suite it is only the default. A choice made for a run replaces it.
- On a workspace it is a rule: every run on a shared agent goes to one that carries it, whatever was chosen.

A run waits, and says why, when its chosen agent is offline, draining, too small or no longer open to it. Choosing an
agent that is offline or draining is accepted. One remote agent runs 16 runs at most.

Two runs never hit the same target at once. A target that certainly means "this machine" (a loopback address,
`localhost`, `*.localhost`, `host.docker.internal`, `gateway.docker.internal`, `0.0.0.0` or `172.17.0.1`) is counted
per agent, so two people can each test their own build at the same time. A `.local` name or a name without a dot may
be one shared server, so it is one run at a time everywhere. Two agents on one computer can hit one local service
together: run one agent per computer.

Put the target where the chosen agent's engines can reach it.

## Personal agents

A personal agent belongs to one person, usually their laptop with a build running locally.

- Add it under **My agents**, at the top beside your name, then follow [Add an agent](/guides/remote-agents/#add-an-agent). You can have 3, and an installation 32 in all, apart from its 64 shared agents. Adding one
  needs a signed-in user who can run tests somewhere, and a browser: tokens and local pairing cannot add one.
- It takes only runs you start on it by name. It never takes unnamed or labelled runs, exports, or anyone else's runs,
  administrators' included. Labels on it mean nothing.
- A workspace's required label does not apply to your run on your own agent. Whether a workspace takes
  personal agents at all is its own setting: **Settings**, **Allow personal agents**, off in a new workspace. An Owner
  or Admin turns it on there, or with
  `PUT /api/v2/organizations/{organizationId}/workspaces/{workspaceId}/personal-agents` and `{"allowed": true}`.
- Every add, removal, share or take and change of **Allow personal agents** is in the audit log.
- Administrators see it, and can drain or revoke it. The Owner or an installation Admin can also make a shared agent their own
  (**Make mine**) and share it again. Only its owner can share a personal agent.

Its owner receives what any run sends to an agent: the suite's configuration, its input files and the names of the
secrets it refers to. Secret values are configured on each agent host, never sent. The owner also controls the machine,
so the results of runs on it are only as trustworthy as they are.

A queued run that names a personal agent stays queued, and says its agent is unavailable, if the agent is revoked, its
owner is disabled or loses the right to run in that workspace, or the workspace turns personal agents off. Beetle does
not move it elsewhere or cancel it. Cancel it, or restore what was taken away. Making a shared agent personal does the
same to other people's runs that named it; their unnamed runs go to another agent. Runs already on the agent finish.
