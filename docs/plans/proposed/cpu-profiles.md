# CPU profiles in a run

Status: proposed. Not approved, nothing is built.

## Goal

Target readings show that a service used a lot of CPU. They do not show which code used it.
A run should be able to collect one CPU profile from the service while it is under load, and
show the functions that used the most time.

## What the user sees

- A suite may name a profile path. Each run has a **Record a CPU profile** switch, off by default,
  because profiling slows the service a little.
- The result gains a **CPU profile** section: the top functions by own time and by total time, a
  flame graph, and the file to download.
- A run with a profile says so, and a comparison warns when only some of its runs have one.
- A missing or failed profile is reported with its reason and never changes the outcome.

## Service side

One `GET` that profiles for the requested time and returns the profile as the response body:

`GET /debug/cpuprofile?durationMs=10000`

It is off by default, never public, allows one profile at a time, and writes nothing to the
service's disk. The stats endpoint guide (`service-health.md`)
gains a second example. The first format is V8's `.cpuprofile` (Node.js). Go's `pprof` comes next.

## Lab side

1. **Suite:** optional `targetProfile` with `path`, `durationMs` (1,000 to 30,000) and `format`.
2. **Run:** a `recordProfile` choice, stored with the run.
3. **Engine:** one request to the target, with the same address rules as target sampling. It starts
   when the load has settled and must finish before the load ends. If the load is too short, the
   run refuses at the start and says how long it must be.
4. **Storage:** the profile is one more result file, inside the run's output budget, with its own
   size limit. Over the limit it is dropped and reported, not cut short.
5. **Reading it:** the chart worker parses it with limits on size, nodes and depth, because the
   file comes from outside. The page receives a prepared summary, not the raw file.
6. **API and MCP:** the summary is readable with the Read permission, so an agent can name the slow
   functions.

## Not included

- Heap snapshots: they pause the service and contain user data.
- Profiles over several copies of a service, or continuous profiling.
- Source code or source maps. Bundled code shows its bundled names.

## Order

1. Suite and run fields, engine request, stored file and download.
2. Parsing, top functions, API and MCP.
3. Flame graph and comparison warning.
4. `pprof` for Go.

Build it after the faster result transfer, because profiles can be several megabytes. Before step 1,
measure the size of a 10-second profile and how much it slows a busy Node.js service.

## Decisions needed

1. Off by default, chosen for each run (recommended), or always on when the suite names a path.
2. `.cpuprofile` first and `pprof` later (recommended), or both at once.
