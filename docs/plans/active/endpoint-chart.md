# One chart for every endpoint

Status: approved on 24 December 2026. Starts after [YAML](environments.md#build-order), step 2 of environments.

## Problem

While a run is going, only the first six requests of a suite get their own row, in suite order. The seventh is missing
from the table even when it is the slow one. After the run, the chart keeps run totals only: which endpoint was slow,
and when, cannot be seen.

## What the user gets

One panel, the same on the live page and in the result:

- **A chart with one line per endpoint**, named by method and path.
- **A table beside it** (below it on a phone), slowest first, sortable by every column: requests, requests per second,
  p50, p95, p99, the worst window and failures.
- **One switch** above the chart: p50, p95, p99, requests per second or failures. It starts at p95.
- **Click a name** to show only that line, and again to bring the others back. Hovering a name or a line highlights both.
- **Colour follows the endpoint**, not its rank, so a line keeps its colour when the order changes. The name is always
  readable without the colour.

It replaces the live "Where the requests go" table and the result's endpoint table. The run totals chart stays.

## Rules for the figures

- A percentile in the table is that of all the requests counted so far, from the merged distribution. Percentiles of
  windows are never averaged. "Worst window" is the highest window value and is labelled so.
- A window without requests is a gap: the line breaks, and is never drawn as zero or joined.
- An endpoint used by several scenarios is one line, from its merged distributions.
- Percentiles stay labelled as histogram estimates.
- A figure that was not measured is shown as missing, with the reason.

## What limits it today

| Where                | Today                                                                                                                                              |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live selection       | 20 series, 6 of them endpoints (`contracts/src/k6-live`, [decision 014](../../decisions.md#014-live-metric-approval-authority))                    |
| Live frame           | 64 KiB, in the mailbox, the engine link and the API                                                                                                |
| History during a run | The same selection, at most 600 windows and 1.5 MB a run ([decision 076](../../decisions.md#076-a-run-that-is-still-going-keeps-its-chart-so-far)) |
| Recorded chart       | Run totals only; the archive (`metric-windows.ndjson`) already holds every endpoint's windows                                                      |

p99 needs no new measurement: the live values and the archive already carry p50, p90, p95 and p99.

## Design

- **A compact endpoint part** in the live frame, beside the 20 series, not a longer list of full series. Per endpoint and
  window it holds the request's index, count, failures, p50, p95 and p99, and the same figures so far. Names come once,
  from the approved selection. The selection still comes from the compiled suite, never from the engine (decision 014).
- **The same part in the interim history**, so a reload keeps every line. Its thinning rule stays.
- **The recorded chart** is built from the archive by the chart worker, with every endpoint.
- **Older agents** send no endpoint part. The page then shows today's six rows and says that the agent needs an update.
  Older runs are rebuilt from their archive while it is kept, otherwise the page says what is missing.

## Limits, set by measuring

Before building the page, measure frames of 6, 20 and 64 endpoints (64 is the most a suite may have): frame bytes, the agent's
and k6's CPU, history bytes for a 60-minute run, and the browser's drawing time. The extra work must not change the
load's own figures.

The table lists every endpoint in any case. If drawing or sending every line costs too much, the chart draws the slowest
ones plus any the user clicked, and says how many are not drawn. Nothing is left out silently.

### Measured

On synthetic windows with 20 requests per endpoint a second, on an Apple laptop's efficiency cores (a slow case):

| Figure                                      | 6 endpoints    | 20 endpoints   | 64 endpoints   |
| ------------------------------------------- | -------------- | -------------- | -------------- |
| Live frame without / with the part (64 KiB) | 10.1 / 10.6 KB | 10.1 / 11.7 KB | 10.2 / 15.3 KB |
| The same, compressed as sent                | 2.0 / 2.2 KB   | 1.9 / 2.5 KB   | 2.0 / 3.5 KB   |
| 900 frames (30 minutes) of the 8 MiB share  | 1.9 MB         | 2.2 MB         | 3.1 MB         |
| Engine work per 1 s window for the part     | 1.4 ms         | 4.2 ms         | 12.6 ms        |
| Interim history row without / with the part | 7.3 / 7.5 KB   | 7.3 / 8.0 KB   | 7.3 / 9.4 KB   |
| Windows of this kind a 32 MiB archive holds | 1158           | 363            | 114            |
| Rebuilding from a 32 MiB archive            | 4.3 s, 94 MB   | 4.4 s, 97 MB   | 4.1 s, 103 MB  |

The part runs in the engine's wrapper, not in k6; at 64 endpoints it is about 1.3 % of one core. The agent's work to
read a frame did not measurably change (4 to 5 ms either way, one frame every 2 s).

The interim history keeps its bounds (600 windows, 1.5 MB). Its spacing doubles from 2 s until the run fits: one row
per 16 s for a run of 30 or 35 minutes and per 32 s for a 60-minute run, with the part or without it.

The synthetic windows above are larger than a real run's. A real run of 30 minutes with 20 endpoints at 100 requests
a second wrote about 70 KB a window: after 448 windows (31.36 MB) its chart history was full (092). The run went on
and its figures cover all of it. Its endpoint chart shows the recorded part and marks where that ends; the table under
it says it covers only that part, and the whole-run table is below.

Chosen limits:

- Every endpoint (up to 64) is sent, kept and listed. A frame's part is dropped, never the 20 series, when the live
  budget could not carry it on every later write.
- The chart draws every endpoint that has requests, or the one that was clicked. Measured in headless Chrome with 900
  points per line: 64 lines draw first in 22 ms and update in about 18 ms; with the processor slowed four times, in
  about 110 ms at first and 60 ms for each new frame or switch of figure (20 lines: 20 ms).
- A recorded chart lists at most 900 windows and 1.9 MB, from at most 3600 windows.

## Build order

1. Measure, then fix the limits here.
2. Contract, engine, agent and backend: the endpoint part, live and in the interim history.
3. The recorded chart from the archive.
4. The panel, on both pages, on desktop and phone.

Check by hand with a synthetic service of many endpoints: one slow, one failing, one rarely called. Compare the table
with the native k6 summary, reload in the middle of a run, and use an older agent.

## Not included

Metrics defined by the user: a suite cannot define any. Lines per status code or per scenario. Several runs in one
endpoint chart: comparison stays as it is.
