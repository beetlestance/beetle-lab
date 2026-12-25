---
title: Results
description: The result, report, live metrics, warnings, target readings and run comparison, and how to read each honestly.
sidebar:
  order: 3
---

Every finished run keeps a sealed set of artefacts. The UI, reports and exports
are all derived from that set; nothing recalculates metrics from scratch.

A finished run's page opens with the outcome and a one-line summary, then
**Summary** figures, **Thresholds** with each rule's result, and the **Script
version** the run used, with **View script**. Below, four tabs hold the detail:
**Report**, **What happened** (the run's timeline), **Artifacts** and
**Diagnostics**. A figure the run did not record is left out or shown as unknown,
never as zero.

## A run that was set aside

A run's page shows **This run was set aside** when Beetle Lab found that the stored records of that
one run disagree with each other, for example its saved output no longer matches its receipt.
Instead of stopping the backend, it leaves that run alone: its results and files stay as they are,
background clean-up skips it, and it cannot be deleted (the API answers `409 conflict` and shows
`setAside` on the run). Every other run keeps working. The notice names the reason, such as
`charge_mismatch`, and when it was found; the backend log has one `attempt_set_aside` line with the
run and attempt IDs. Keep the run and report it with that line.

## Artefacts

| Artefact        | Contents                                                                  |
| --------------- | ------------------------------------------------------------------------- |
| Result          | Outcome, rule results and the summary k6 produced                         |
| Numeric metrics | Per-request and per-assertion series used for history and charts          |
| Warnings        | Counts of k6 warnings such as insufficient VUs or high metric cardinality |
| Diagnostics     | Bounded, redacted codes describing problems during the run                |
| Raw k6 log      | What k6 wrote to its error output, up to 64 KiB; see [below](#raw-k6-log) |
| Target readings | Optional runtime figures sampled from your service                        |

The **Artifacts** tab lists each artefact with its size and SHA-256. Downloads are
checked against both before the browser receives the end of the file.

### Raw k6 log

`k6-native-log.txt` holds k6's own log lines exactly as k6 wrote them, so it can
contain target URLs, error text from your service and anything else k6 printed. It
keeps the first 64 KiB; a longer log ends with a line saying how many bytes were
kept and how many k6 wrote. A run that printed nothing has no raw log.

It can be read for **90 days** after the run was requested, or as long as the run is
[pinned](/concepts/retention/#pinning-runs). After that, opening or downloading it
answers `410 artifact_expired`. The file itself is removed with its run, by deleting
the run or applying retention. Until then it stays on disk and in backups, so treat
backups as confidential. The administrator sets the number of days with
`BEETLE_K6_RAW_LOG_DAYS` ([self-hosting](/guides/self-hosting/#where-the-data-lives)).
`0` turns downloads off, even for pinned runs. A change applies at once, to old runs
too. Exported scripts never include the raw log.

## Performance report

The **Report** tab shows request, assertion and resource figures in one view.
**Download report** saves it as text, and the per-interval metrics are among the
artefacts as CSV. In the CSV, a blank cell means the value was not available. Rates are never recomputed and percentiles are never averaged across
series; what you see is what k6 measured.

## Live metrics

While a run is active, the live run page refreshes target metrics about every 2 s.
**Pause stream** stops the page updating without affecting the run. A
snapshot older than 10 s is not shown as current. After the last request the page
shows **Load finished** (**Load plan finished** with an earlier remote agent) over the
last live figures. Live figures are a preview; the sealed result is the record.

## Endpoints

The live page and the result show the same panel: a chart with one line per
endpoint, named by method and path, and a table of every endpoint in the suite.

- Switch the chart between **p50**, **p95**, **p99**, **requests a second** and
  **failures**. A gap in a line means that no requests were counted then.
- The table is sorted slowest first by p95; any column header sorts by it. Its
  percentiles are those of all requests counted, merged from the recorded
  distributions, and are histogram estimates. **Worst p95 window** is the highest
  p95 of any one second.
- The chart draws a line for every endpoint that has requests. Colours repeat in a
  long suite: point at a line to see its name, or choose a name in the table to
  show only that line, and choose it again to bring the others back.

During a run the chart shows the windows the page received, about one in two; the
table counts every request. After the run the chart is rebuilt from the run's
metric archive, up to 900 points per line. A run whose archive is not kept shows
the whole-run table without the chart, and says so. A long, busy run can fill its
chart history before it ends. The endpoint chart and table still cover the whole
run, from a small copy kept with the result; the other charts end where the
recording stops, and say so, as the endpoint chart of an older run does. A run on
a remote agent from an earlier release follows only the first six requests live
until the agent is updated.

## Warnings

Warnings explain conditions that may distort a measurement, for example k6 running
out of VUs to keep a requested arrival rate. They are advice: they never change a
rule's result. If some warning output could not be classified, warning coverage is
marked partial.

## Target readings

If you enable target sampling, the engine polls a URL on your service during the
execute phase (every 1–60 s, one request at a time, no credentials, at most 64 KiB
per reply, up to 256 samples). These are figures your service reports about
itself, such as memory or garbage collection, and they are labelled as such, never
as engine measurements.
[Show your service's memory and CPU](/guides/service-health/) explains how to add that URL.

## Load advice

When a run shows dropped iterations, the UI can suggest how many VUs would sustain
the requested rate: the median iteration duration × rate × (1 + headroom). Headroom
defaults to 20 %. It needs complete coverage of the execute phase; otherwise it
says it cannot advise.

k6 logs an insufficient-VUs warning only when it reaches `maxVUs`. It also drops
iterations below that, when it cannot start virtual users fast enough, for example
when the load generator is short of CPU. The Warnings panel then reports the drops
instead of a clean run, and marks the estimate as a lower bound, because a few very
long iterations hold VUs far longer than the median suggests.

## When k6 itself is the limit

While a run executes, the agent samples the k6 container's CPU and memory every few
seconds. If k6 used at least 90 % of its CPU budget for half or more of the time it
was sending load, the result opens with **k6 ran short of CPU, so latency here is
overstated**. A k6 waiting for CPU counts that wait as request time and drops
iterations, so the service looks slower than it is. Raise the run's CPU budget, or
lower the rate, and run again before judging the service. Time when k6 was idle,
such as the cooldown, does not count.

A peak at 85 % or more of the memory budget shows **k6 came close to its memory
limit**: lower `maxVUs` or raise the memory budget. **Diagnostics → Load generator**
always lists the CPU budget, the time at the CPU limit, the highest CPU use and the
peak memory.

## Comparing runs

Compare two to four finished runs of the same workspace. History filters by environment.

1. Open the workspace's **Runs** tab and tick the runs. Only finished runs can be
   ticked. The first one you tick is the **baseline**.
2. Choose **Compare 2** (the number follows your selection).

The comparison shows each run with its status, the baseline marked **Baseline**
and **Make baseline** on the others. Whole-run figures show how far each run
moved from the baseline: a relative change, percentage points for rates, or
"same". Where either side has no value, no change is shown. **What was different
between the runs** lists revision, engine profile, limits, execution policy and
note, and a chart shows one chosen metric for each run.

- Metrics are matched by the stable identity of each request and assertion, even
  if they were renamed between revisions. Removed ones show as not applicable.
- Configuration differences are listed field by field, without secrets, headers,
  bodies or URLs. Across environments, a warning and a table show the stored values,
  secret names, requests (method and path), load and rules that differ.
- Warnings point out what could make the runs unequal: different target revision,
  contention from other runs, unknown secret versions, disabled sampling, or a
  missing or partial result.
- Each run shows the [agent](/guides/remote-agents/) it ran on, that host's CPU,
  memory, architecture, operating system and Docker version, and the CPU and memory
  reserved for the run, all as they were then. Warnings at the top say when the
  agent, the host or the reserved size differs from the baseline, or the agent was
  [not recorded](/guides/remote-agents/#compare-runs-from-different-hosts).
- Each run's chart keeps its own time axis and scale; the charts are not overlaid.

A comparison states differences; it never claims two runs were equivalent. The `compareRuns` API
operation returns the same comparison as JSON, also with the [personal access token](/guides/automation/).

## Exports

From a suite revision you can export a standalone k6 script that runs the same
plan outside Beetle Lab. Export runs as its own admitted job, produced by the same
compiler the engine uses, and is never a run. A revision that uses a secret is
refused rather than exported partially. See [Export a k6 script](/guides/export-scripts/).
