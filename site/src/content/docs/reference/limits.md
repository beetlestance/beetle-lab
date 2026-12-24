---
title: Limits
description: Every fixed size, count and time limit you can run into. Run budgets and capacity are settings, not limits.
sidebar:
  order: 1
---

These limits are built in. Run budgets and capacity are separate: they are
settings, inherited from installation to organisation to workspace; see
[Organisations and workspaces](/concepts/workspaces/).

## Names

| Limit                            | Value          |
| -------------------------------- | -------------- |
| Organisation name                | 48 characters  |
| Workspace, folder and suite name | 128 characters |

## Suites

| Limit                                | Value                                      |
| ------------------------------------ | ------------------------------------------ |
| Suite configuration                  | 1 MiB                                      |
| JSON values in a suite configuration | 64,000; 4,096 items in one list; 64 levels |
| Named requests per suite             | 64                                         |
| Scenarios shown in the suite summary | 8                                          |

## Inputs

| Limit         | Value                                            |
| ------------- | ------------------------------------------------ |
| One input     | 8 MiB                                            |
| Upload piece  | 64 KiB                                           |
| Folder import | 128 files, 8 MiB each, 128 MiB in total, depth 8 |

## Datasets

| Limit                     | Value   |
| ------------------------- | ------- |
| Datasets per suite        | 64      |
| Rows per dataset          | 10,000  |
| Columns per dataset       | 64      |
| Cells across all datasets | 250,000 |
| Characters per cell       | 4,096   |

## Request bodies and templates

| Limit                         | Value             |
| ----------------------------- | ----------------- |
| Body, literal or rendered     | 8 MiB             |
| All content loaded by one run | 32 MiB, per use   |
| Template source               | 4,096 characters  |
| Template substitution         | 65,536 characters |

## Runs

| Limit                                                    | Value                          |
| -------------------------------------------------------- | ------------------------------ |
| Attempts per run                                         | 1; there is no automatic retry |
| Runs executing at once on one agent                      | 8; more wait for a free slot   |
| Grace after a cancel before the engine is forced to stop | 5 s                            |
| Live metric refresh                                      | about every 2 s                |
| Live snapshot shown as current                           | up to 10 s old                 |
| Runs in one comparison                                   | 2 to 4                         |

## Target readings

| Limit                        | Value     |
| ---------------------------- | --------- |
| Sampling interval            | 1 to 60 s |
| Concurrent sampling requests | 1         |
| Reply size                   | 64 KiB    |
| Samples per run              | 256       |

## Automation client

| Limit            | Value                             |
| ---------------- | --------------------------------- |
| Request file     | 4 KiB                             |
| `--wait-ms`      | up to one hour, checked every 2 s |
| Session lifetime | up to 8 hours                     |
