---
title: Record CPU and memory profiles
description: Let a run record a CPU profile and the memory held by function from your Node.js service, and see which functions cost the most.
sidebar:
  order: 1.8
---

[Target runtime figures](/guides/service-health/) say that the service was busy or grew. A profile says which functions did it.
Give the service routes that start and stop its own profiler, and choose what to record when you
start a run. Beetle Lab starts the recording before the load and collects it afterwards, so nothing
is written to the service's disk.

Three recordings are available, and each is off unless a run chooses it:

- **CPU profile**: where the time went. A `.cpuprofile` file.
- **Memory held by function**: which functions allocated the memory that was still held when the load
  ended. A `.heapprofile` file from V8's sampling heap profiler, not a heap snapshot: it holds
  function names and sizes, never your data.
- **Heap snapshot**: everything the service has in memory after the load. See [below](#heap-snapshots)
  before you turn it on.

## The routes

| Call                | Body                                               | Answer                                                    |
| ------------------- | -------------------------------------------------- | --------------------------------------------------------- |
| `POST <path>/start` | `maxDurationMs`, and the sampling interval in JSON | 2xx once recording; 409 if a recording is already running |
| `POST <path>/stop`  | none                                               | 200 with the profile itself as the body                   |

The interval is `samplingIntervalMicros` for CPU and `samplingIntervalBytes` for memory. End the
recording yourself after `maxDurationMs`, so that a lost stop does not leave the profiler running.

## Example for Node.js

`profiles.mjs`, using only Node.js itself:

```js
import { Session } from 'node:inspector/promises';

const session = new Session();
session.connect();

const kinds = {
  'cpu-profile': {
    async start({ samplingIntervalMicros = 10_000 }) {
      await session.post('Profiler.enable');
      await session.post('Profiler.setSamplingInterval', { interval: samplingIntervalMicros });
      await session.post('Profiler.start');
    },
    async stop() {
      const { profile } = await session.post('Profiler.stop');
      await session.post('Profiler.disable');
      return profile;
    },
  },
  'heap-profile': {
    async start({ samplingIntervalBytes = 32_768 }) {
      await session.post('HeapProfiler.enable');
      await session.post('HeapProfiler.startSampling', { samplingInterval: samplingIntervalBytes });
    },
    async stop() {
      const { profile } = await session.post('HeapProfiler.stopSampling');
      await session.post('HeapProfiler.disable');
      return profile;
    },
  },
};
const running = new Map(); // kind -> the timer that ends it

/**
 * POST /debug/<kind>/start and /debug/<kind>/stop. `body` is the parsed JSON of a start.
 * Returns what to answer: a status and, for a stop, the recording itself.
 */
export async function profileRoute(kind, action, body = {}) {
  const recorder = kinds[kind];
  if (!recorder) return { status: 404 };
  if (action === 'start') {
    if (running.has(kind)) return { status: 409 };
    running.set(kind, null); // taken before the first await, so two starts cannot overlap
    try {
      await recorder.start(body);
    } catch (error) {
      running.delete(kind);
      throw error;
    }
    // Ends by itself if the stop never arrives.
    const limit = Math.min(Number(body.maxDurationMs) || 600_000, 3_600_000);
    const timer = setTimeout(() => {
      running.delete(kind);
      recorder.stop().catch(() => {});
    }, limit);
    running.set(kind, timer.unref());
    return { status: 204 };
  }
  const timer = running.get(kind);
  if (action !== 'stop' || !timer) return { status: action === 'stop' ? 409 : 404 };
  clearTimeout(timer);
  running.delete(kind);
  return { status: 200, body: JSON.stringify(await recorder.stop()) };
}
```

Call it from your router, behind a setting that is off by default, on a network the internet cannot reach. With plain
`node:http`:

```js
import { profileRoute } from './profiles.mjs';

// Inside your request handler.
const debug = /^\/debug\/(cpu-profile|heap-profile)\/(start|stop)$/.exec(request.url);
if (profilesEnabled && debug && request.method === 'POST') {
  let text = '';
  for await (const chunk of request) text += chunk;
  const reply = await profileRoute(debug[1], debug[2], text ? JSON.parse(text) : {});
  response.writeHead(reply.status, { 'content-type': 'application/json' });
  return response.end(reply.body);
}
```

A profile covers the main thread of the process that answered. Behind a load balancer, `start` and
`stop` can reach different copies, so record against a single copy.

## Heap snapshots

A heap snapshot can hold passwords, tokens or user data. Beetle Lab takes one only from a target on
the agent's own machine, such as `localhost` or `host.docker.internal`; a container or host name is
refused. It is taken last, after the cooldown, and pauses the service while it is written.

One route, called once with no body, answers with the snapshot:

```js
import { pipeline } from 'node:stream';
import { getHeapSnapshot } from 'node:v8';

// Inside your request handler, behind a setting of its own that is off by default.
if (snapshotsEnabled && request.url === '/debug/heap-snapshot' && request.method === 'POST') {
  response.writeHead(200, { 'content-type': 'application/json' });
  return pipeline(getHeapSnapshot(), response, () => {});
}
```

- Taking one needs about as much memory again as the heap. A service near its memory limit can be
  killed by it.
- Beetle Lab keeps it gzipped, up to 32 MiB: a heap of 70 to 100 MiB fits, depending on what is in
  it. A larger one is reported as too large and not stored.
- It is kept as long as the run. Only an Owner or Admin can delete the run, and an S3 bucket with
  versioning may keep an old copy.
- Downloading it needs permission to run tests. Beetle Lab never opens it, and no MCP tool returns
  it. Unzip the file and load it in the **Memory** tab of your browser's developer tools.

## Turn it on in a suite

```json
"recordings": {
  "cpuProfilePath": "/debug/cpu-profile",
  "memoryProfilePath": "/debug/heap-profile",
  "heapSnapshotPath": "/debug/heap-snapshot"
}
```

All are paths under the target. Beetle Lab adds `/start` and `/stop` to the two profile paths and
calls `heapSnapshotPath` as it is. Give at least one. `format` is optional, and `v8` is the only one.

Then tick the recordings in the **Start run** dialog. The API takes `recordings` on `createRun`, and
the MCP tools are `start_run` and `get_run_profiles`.

The result gets a **Profiles** section with a flame graph, the top functions and the files to download.
In the graph, callers are above what they call, a wider frame took more, and selecting a frame widens
it. Idle time and frames under 0.2% of the whole are left out. Open a file in
Chrome DevTools (the Performance panel for CPU, the Memory panel for memory). The names are those of
the code that ran, so bundled code shows its bundled names unless you open it beside your source maps.

- A missing recording says why and does not change the run's outcome.
- Each recording has a size limit, added to the run's output limit. A larger one is not kept.
- Recording costs some CPU. Compare runs made with the same recordings; a comparison warns when they
  differ.
- A profile names your functions and file paths. Anyone who can read the run can download it.
