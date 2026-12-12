---
title: Use Beetle Lab with an AI agent
description: Give a coding agent the Beetle Lab skill so it can write suite configurations, run load tests, read results and export scripts for you.
sidebar:
  order: 2.5
---

Every installation ships a skill: one Markdown file that teaches an AI coding agent
how to use Beetle Lab's public API. With it, you can ask in plain words, for example
"load test the product API at 50 requests a second for five minutes and tell me if
p95 stays under 300 ms", and the agent writes the suite, starts the run, waits for
it and explains the result.

The skill is served by your own installation, so it always matches the version you
run. It works with any agent that reads skill files, such as Claude Code, and with
others if you point them at the file.

## Install the skill

Replace the origin with the address you open Beetle Lab on. For Claude Code:

```sh
mkdir -p ~/.claude/skills/beetle-lab && curl -fsS -o ~/.claude/skills/beetle-lab/SKILL.md \
  http://127.0.0.1:4567/reference/beetle-lab/SKILL.md
```

For another agent, save the same file where that agent looks for skills or
instructions. You can also download it in the app: open `/reference` (or press
Ctrl+K or ⌘K and choose **API reference**), then **Download agent instructions**.

Download it again after you [upgrade](/guides/upgrade/), so the agent learns any new
fields.

## What the agent can do

| Ask for                      | What the agent does                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------- |
| A new test                   | Writes a suite configuration from a worked example, saves it as a revision and fixes any errors the API reports |
| Service health during a test | Adds target sampling when your service has a stats endpoint, so the result shows its memory and CPU             |
| A run                        | Sizes the budget for the test, checks there is room in the pool, starts the run and waits for it                |
| A result                     | Reports the outcome, which rules failed and why, and keeps partial results marked as partial                    |
| A slow result                | Checks whether k6 itself ran short of CPU before blaming the service                                            |
| A waiting run                | Tells you what the run is waiting for, such as output space, instead of just "queued"                           |
| A comparison                 | Compares two to four finished runs and says whether they are comparable                                         |
| The breaking point           | Uses a `ramp-until` load plan to find the rate at which latency crosses your limit                              |
| A standalone script          | Exports a k6 script for a saved revision                                                                        |

The skill includes a complete example configuration. A test compiles that example
with the same compiler the engine uses, so it cannot fall out of date.

## What it will not do

The skill keeps the agent inside the same rules as the app:

- It tests only the targets you name, with the budget you allow.
- It uses only the public API. It never reads the agent's credential, calls Docker
  directly or works around a refusal.
- It never puts a credential in a configuration. Secrets stay references that the
  installation resolves.
- It never deletes runs or results unless you ask, and never shrinks a run's output
  allowance to squeeze it into a full pool.
- It retries a lost request once with the same request ID, so it cannot start a
  second run by accident.
- It does not cancel a run when its own wait ends; it cancels only when you ask.

## Before you start

- The agent needs to reach the installation's address from where it runs.
- Sessions use the same local sign-in as the browser. On a
  [paired installation](/guides/automation/#paired-installations) you give the agent
  the pairing token yourself.
- For pipelines that only start a saved suite and fail the build, the
  [automation client](/guides/automation/) is simpler and needs no agent.
