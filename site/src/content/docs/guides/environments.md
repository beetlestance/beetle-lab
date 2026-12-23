---
title: Run one suite in several environments
description: Write a suite once with variables, give each environment its values, and keep production guarded.
sidebar:
  order: 7.6
---

An environment is a place a suite runs, such as your machine, a shared stage or production. A suite is written once;
each environment fills in what differs. A suite that lists no environments runs as before.

## Make environments

An Owner or Admin adds them under the organisation's **Environments**. Each has a name, a type, values, references to
secrets, a default agent and limits. The type cannot be changed later:

| Type    | Before a run          | Personal agents | Access tokens can run it             |
| ------- | --------------------- | --------------- | ------------------------------------ |
| `local` | Nothing               | Yes             | Yes                                  |
| `stage` | Confirmation, if set  | Only if allowed | Yes, unless it asks for confirmation |
| `prod`  | Type its name, always | Never           | No                                   |

## Values

Write them as `NAME=value` lines:

```sh
CATALOG_URL=https://catalog.stage.example.com
RPS=50
```

They can be set for the organisation, a workspace, a suite, and, in `local` only, for yourself under **My local
values**. The narrower one wins, and the start dialog shows where each came from. **Values are not secret.** Keep
secrets in secret references.

## Write the suite

Use `${NAME}` wherever a value goes: the target, a rate, a duration, a path, a header, a pass rule. In the editor, add
each environment on its tab and set the suite's own values there.

Tick which requests run where. In a suite that runs in `prod`, a request that is not a `GET` runs nowhere until you
choose.

## Start a run

Choose the environment. The dialog shows the address, the values, the requests, the peak load, the pass rules and the
agent before anything is sent. A `local` run must name an agent or a label, because `host.docker.internal` means the
machine the agent is on.

## What protects production

- Only a signed-in person can run or change a protected environment.
- Its addresses are refused in every run outside a prod environment. Addresses are compared as written, so another
  name for the same service is not recognised.
- A run that would break the environment's rate or duration limit does not start.

These are guard rails, not access control: an exported script or another tool is not covered.
