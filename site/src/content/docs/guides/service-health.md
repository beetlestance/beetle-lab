---
title: Show your service's memory and CPU
description: Add a small stats endpoint to your service so each run shows its memory, CPU, event-loop delay and garbage collection next to the load.
sidebar:
  order: 1.7
---

k6 measures your service from the outside. To see what the service itself was doing, give
it an endpoint that returns its own figures as JSON. Beetle Lab polls it before, during and
after the load and adds a **Target runtime** section to the result.

## What to return

A `GET` that answers 200 with a JSON object, using the names below. Return only what you
have: a missing field is left out, and extra fields are ignored. Values must be numbers of
zero or more.

| Field                                          | Meaning                                                        |
| ---------------------------------------------- | -------------------------------------------------------------- |
| `rss`                                          | Memory the process holds                                       |
| `usedHeapSize`, or `heapAlloc`, or `heapInuse` | Heap in use; the first one present is charted                  |
| `totalHeapSize`, `heapSizeLimit`               | Heap reserved, and the most it may grow to                     |
| `external`, `arrayBuffers`                     | Memory outside the heap, such as buffers                       |
| `cpuPercent`                                   | CPU since the previous reading; 100 is one full core           |
| `eventLoopDelay.mean`, `.p90`, `.p99`, `.max`  | How long the event loop was held up since the previous reading |
| `gc.count`, `gc.totalMs`                       | Collections and time spent in them since the process started   |
| `gc.pauseWindow`                               | The latest pauses, described below                             |
| `activeHandles`, or `goroutines`               | Open sockets and timers, or goroutines                         |
| `uptime`                                       | Time since the process started                                 |

The endpoint is not only for Node.js. A Go service can return `heapInuse` and `goroutines`,
for example.

## Example for Node.js

```js
import v8 from 'node:v8';
import { monitorEventLoopDelay, PerformanceObserver } from 'node:perf_hooks';

const resolution = 10;
const loop = monitorEventLoopDelay({ resolution });
loop.enable();

const generation = Date.now(); // a new value each time the process starts
const gc = { count: 0, totalMs: 0, recentMs: [] };
new PerformanceObserver((list) => {
  for (const { duration } of list.getEntries()) {
    gc.count += 1;
    gc.totalMs += duration;
    gc.recentMs = [...gc.recentMs, duration].slice(-16);
  }
}).observe({ entryTypes: ['gc'] });

let last = { cpu: process.cpuUsage(), at: performance.now() };

export function procstats() {
  const cpu = process.cpuUsage();
  const at = performance.now();
  const usedMs = (cpu.user + cpu.system - last.cpu.user - last.cpu.system) / 1000;
  const cpuPercent = at > last.at ? (usedMs / (at - last.at)) * 100 : 0;
  last = { cpu, at };

  // The timer's own interval is part of every reading, so take it off.
  const delay = (ns) => (Number.isFinite(ns) ? Math.max(0, ns / 1e6 - resolution) : 0);
  const eventLoopDelay = {
    mean: delay(loop.mean),
    p90: delay(loop.percentile(90)),
    p99: delay(loop.percentile(99)),
    max: delay(loop.max),
  };
  loop.reset(); // the next reading covers only the time since this one

  const memory = process.memoryUsage();
  return {
    rss: memory.rss,
    usedHeapSize: memory.heapUsed,
    totalHeapSize: memory.heapTotal,
    heapSizeLimit: v8.getHeapStatistics().heap_size_limit,
    external: memory.external,
    arrayBuffers: memory.arrayBuffers,
    cpuPercent, // 100 is one full core, so this can pass 100
    eventLoopDelay,
    gc: {
      count: gc.count,
      totalMs: gc.totalMs,
      pauseWindow: { generation, through: gc.count, recentMs: gc.recentMs },
    },
    activeHandles: process.getActiveResourcesInfo().length,
    uptime: process.uptime(),
  };
}
```

Return `procstats()` from a route such as `/debug/procstats`.

Three details decide whether the figures describe your test:

- **CPU and event-loop delay cover the time since the previous reading.** An average since the
  process started hides a short test. Let one program poll the endpoint at a time, because each
  reading starts a new period.
- **Do not cap `cpuPercent` at 100.** Garbage collection and worker threads can take a process
  past one core, and a cap hides it.
- **Take the timer's interval off the event-loop delay.** Node.js includes it, so an idle service
  would otherwise report about 10 ms.

`gc.pauseWindow` lets Beetle Lab find the longest pause during the load, not since the process
started. It has exactly three fields: `generation`, a whole number that changes when the process
restarts; `through`, the number of collections so far; and `recentMs`, up to 16 of the latest
pauses, oldest first. If more than 16 collections happen between two readings, the longest pause
is shown as unknown.

## Keep it private

Anyone who can read the endpoint learns about your service, so:

- turn it on with a setting that is off by default, and do not register the route otherwise;
- never expose it to the internet. Beetle Lab sends no credentials when it polls, so limit it by
  network instead;
- keep heap snapshots, CPU profiles and forced garbage collection off this route. They can pause
  the service or expose user data. Profiles have [their own routes](#record-cpu-and-memory-profiles).

## Turn it on in a suite

```json
"targetSampling": {
  "path": "/debug/procstats",
  "intervalMs": 2000,
  "timeoutMs": 1000,
  "cooldownMs": 30000,
  "units": {
    "rss": "bytes",
    "usedHeapSize": "bytes",
    "totalHeapSize": "bytes",
    "heapSizeLimit": "bytes",
    "external": "bytes",
    "arrayBuffers": "bytes",
    "cpuPercent": "percent",
    "eventLoopDelay.mean": "milliseconds",
    "eventLoopDelay.p90": "milliseconds",
    "eventLoopDelay.p99": "milliseconds",
    "eventLoopDelay.max": "milliseconds",
    "gc.count": "count",
    "gc.totalMs": "milliseconds",
    "activeHandles": "count",
    "uptime": "seconds"
  }
}
```

**Declare the units.** Without them Beetle Lab does not guess: charts show raw numbers, and changes
in memory and garbage collection are left out.

A run keeps at most 256 readings, so `intervalMs` × 256 must cover the load and the cooldown. The
cooldown keeps polling after the load ends, which shows whether memory comes back down. See the
[configuration reference](/reference/configuration/) for the limits.

## Record CPU and memory profiles

The figures above say that the service was busy or grew. A profile says which functions did it.
Give the service routes that start and stop its own profiler, and choose what to record when you
start a run. Beetle Lab starts the recording before the load and collects it afterwards, so nothing
is written to the service's disk.

Two recordings are available, and each is off unless a run chooses it:

- **CPU profile**: where the time went. A `.cpuprofile` file.
- **Memory held by function**: which functions allocated the memory that was still held when the load
  ended. A `.heapprofile` file from V8's sampling heap profiler, not a heap snapshot: it holds
  function names and sizes, never your data.

### The routes

| Call                | Body                                               | Answer                                                    |
| ------------------- | -------------------------------------------------- | --------------------------------------------------------- |
| `POST <path>/start` | `maxDurationMs`, and the sampling interval in JSON | 2xx once recording; 409 if a recording is already running |
| `POST <path>/stop`  | none                                               | 200 with the profile itself as the body                   |

The interval is `samplingIntervalMicros` for CPU and `samplingIntervalBytes` for memory. End the
recording yourself after `maxDurationMs`, so that a lost stop does not leave the profiler running.

### Example for Node.js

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
    async start({ samplingIntervalBytes = 524_288 }) {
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

Call it from your router, behind the same off-by-default setting as the stats route. With plain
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

### Turn it on in a suite

```json
"recordings": {
  "cpuProfilePath": "/debug/cpu-profile",
  "memoryProfilePath": "/debug/heap-profile"
}
```

Then tick the recordings in the **Start run** dialog. The API takes `recordings` on `createRun`, and
the MCP tools are `start_run` and `get_run_profiles`.

The result gets a **Profiles** section with the top functions and the files to download. Open a file in
Chrome DevTools (the Performance panel for CPU, the Memory panel for memory). The names are those of
the code that ran, so bundled code shows its bundled names unless you open it beside your source maps.

- A missing recording says why and does not change the run's outcome.
- Each recording has a size limit, added to the run's output limit. A larger one is not kept.
- Recording costs some CPU. Compare runs made with the same recordings.
- A profile names your functions and file paths. Anyone who can read the run can download it.

## Read the result

These are starting points for a Node.js service, not pass rules. Compare with an earlier run of the
same suite before you draw a conclusion.

| You see                                             | It may mean                                                     |
| --------------------------------------------------- | --------------------------------------------------------------- |
| Heap over 10 MB above the start after the cooldown  | A leak, or a cache filling up. Run longer: a leak keeps growing |
| RSS over 50 MB above the start, heap steady         | Memory held outside the heap, such as buffers                   |
| Active handles more than 10 above the start         | Connections or timers that are not closed                       |
| CPU near 100% of one core while latency climbs      | The service is at its limit: profile it, or run more copies     |
| Event-loop p99 or a garbage collection above 100 ms | Something blocks every request for that long                    |

One sampler talks to one address. Behind a load balancer each reading can come from a different
copy of the service, so test a single copy when you want these figures.
