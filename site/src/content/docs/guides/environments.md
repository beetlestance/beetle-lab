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
values**. The narrower one wins, so a suite's values override the organisation's and the workspace's, in `prod` too.
The start dialog shows where each came from. **Values are not secret.** For a secret, save a reference to it: its
value is never shown, while the reference (name, provider and locator) is.

A run stores the values it used, your own local ones included, so anyone who can read the run can see them.

## Write the suite

Use `${NAME}` wherever a value goes: the target, a rate, a duration, a path, a header, a pass rule. In the editor, add
each environment on its tab and set the suite's own values there.

A suite can be saved before every value is set: it is saved with warnings. The rest of it is still checked, so a bad
identifier, an unknown field or too long a list refuses the save. A suite may name at most 64 secrets, and the values
one configuration uses may add up to 256 KiB.

Tick which requests run where. In a suite that runs in `prod`, a request that is not a `GET` runs nowhere until you
choose.

## Start a run

Choose the environment. The dialog shows the address, the values, the requests, the peak load, the pass rules and the
agent before anything is sent. A `local` run must name an agent or a label, because `host.docker.internal` means the
machine the agent is on.

## What protects production

- Only a signed-in person can run or change a protected environment.
- Its addresses are refused in runs outside a prod environment.
- A run that would break the environment's rate or duration limit does not start, and neither does a retry of one.

An address is read from a prod environment's values as follows:

| Value                                   | Refused elsewhere          |
| --------------------------------------- | -------------------------- |
| `https://api.example.com`               | That scheme, host and port |
| `api.example.com:8443`                  | That host and port         |
| `api.example.com` or `10.0.0.5`         | That host, on every port   |
| A single word, or a path without a host | Nothing                    |
| A bare IPv6 address, such as `fd00::5`  | Nothing                    |

The target a suite composes for `prod`, such as `https://${API_HOST}`, is refused too. Only the organisation's values,
the values of the workspace the run is in and those of the suite being run are read: a prod address set by another
workspace or another suite is not known to it. Another DNS name for the same service is not recognised.

**Set prod addresses at organisation level.** Anyone who may edit a suite can change its prod values, and removing an
address that is set only there lifts the refusal.

These are guard rails, not access control: an exported script or another tool is not covered.
