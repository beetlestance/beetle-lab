---
title: Take a heap snapshot
description: Download what a Node.js service holds in memory after a load, and know where it is allowed and what taking it costs.
sidebar:
  order: 1.82
---

Heap snapshots work with Node.js services only. Leave `heapSnapshotPath` out of a Go suite.

A heap snapshot can hold passwords, tokens or user data, so where a run goes decides whether it may
take one:

| The run is in                | Heap snapshot                                                                                                                     |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| A local or stage environment | Allowed                                                                                                                           |
| A prod environment           | Never, whoever starts the run                                                                                                     |
| A suite without environments | Only from a target on the agent's own machine, such as `localhost` or `host.docker.internal`; a container or host name is refused |

Beetle Lab goes by the type of the [environment](/guides/environments/). Register your production addresses in
a prod environment: Beetle Lab then refuses them, and a snapshot from their hosts, in every other one. The Start run
dialog says so and does not offer the snapshot there.

It is taken last, after the cooldown, and pauses the service while it is written. On a shared stage,
everyone who uses the service waits.

One route, called once with no body, answers with the snapshot. Beetle Lab sends no credentials with the call, so keep
the route off any public address and use HTTPS when the service is on another machine:

```js
import { pipeline } from 'node:stream';
import { getHeapSnapshot } from 'node:v8';

// Inside your request handler, behind a setting of its own that is off by default.
if (snapshotsEnabled && request.url === '/debug/heap-snapshot' && request.method === 'POST') {
  response.writeHead(200, { 'content-type': 'application/json' });
  return pipeline(getHeapSnapshot(), response, () => {});
}
```

- While V8 builds it the service answers nothing, and it can need many times the heap in extra
  memory: see [what to expect](#what-a-snapshot-costs). A service near its memory limit is killed.
- Beetle Lab keeps it gzipped, up to 32 MiB. A larger one is reported as too large and not stored.
  In the measurements below a 50 MB heap of small objects fitted and a 280 MB one did not, while
  280 MB of long strings did.
- The service has 120 s to send it, less when the run has less time left.
- It is kept as long as the run. Only an Admin of the organisation can delete the run, and an S3 bucket with
  versioning may keep an old copy.
- Downloading it needs permission to run tests. If the run's environment is marked **admins only**,
  now or when the run was started, only an Admin of the organisation can download it.
- Every download is written to **Settings > Audit** before the file is sent: who took it, with which
  token if any, from which run and environment. A download that cannot be recorded is refused, so a
  [restored backup](/guides/backup-and-restore/) gives no snapshots.
- Beetle Lab never opens it, and no MCP tool returns it. Unzip the file and load it in the **Memory** tab of your browser's developer tools.

## What a snapshot costs

Approximate figures from a synthetic Node.js 24 service that held either small objects with a few
short strings each, or long strings. Each row was measured three times in a Linux container on a
14-core arm64 machine that was busy with other work (load average 5 to 12), so expect other figures
on yours. The pause is the longest a request waited.

| Heap in use            | Pause      | Extra memory at peak | Snapshot | Gzipped                |
| ---------------------- | ---------- | -------------------- | -------- | ---------------------- |
| 50 MB, small objects   | 1.2 to 2 s | 0.6 GB               | 90 MB    | 14 MB                  |
| 280 MB, long strings   | 1.2 to 2 s | 0.5 GB               | 150 MB   | 6 MB                   |
| 280 MB, small objects  | 11 to 14 s | 3.5 GB               | 530 MB   | 75 to 78 MB (not kept) |
| 500 MB, small objects  | 24 to 32 s | 6.1 GB               | 950 MB   | 132 MB (not kept)      |
| 1000 MB, small objects | -          | over 3.8 GB          | -        | killed at a 5 GB limit |

The number of objects matters more than their size. Try one on a copy you can afford to lose, with
the memory limit it really has, before you rely on it.

Turn it on with `heapSnapshotPath` in the suite's [`recordings`](/guides/profiles/#turn-it-on-in-a-suite).
