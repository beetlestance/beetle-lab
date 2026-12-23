# CPU and memory profiles in a run

Status: approved 23 December 2026. Steps 2 to 5 are built (decision 084); 6 is not started. Step 1 is partly done: file
sizes are measured, the cost of recording is not (the machine was never quiet enough). Defaults: CPU every 10 ms, memory
every 32 KiB.

## Goal

Target readings show that a service used a lot of CPU or memory. They do not show which code did.
A run can record that in the background for the whole load, then collect it once the load is over.

## What is recorded

| Recording          | When                                     | Default | Contains user data |
| ------------------ | ---------------------------------------- | ------- | ------------------ |
| CPU profile        | During the load; collected after it ends | Off     | No                 |
| Memory by function | During the load; collected after it ends | Off     | No                 |
| Full heap snapshot | After the load and the cooldown          | Off     | **Yes**            |

Each run chooses. The CPU and memory recordings cost the service a little, so a run says which ones
it had, and a comparison warns when its runs differ.

**Heap snapshots** are a separate choice for local and stage only. A snapshot holds whatever is in
memory, including tokens, and taking one can need about as much memory again as the heap. The form
says both. Until environments exist, a snapshot is allowed only when the target is an address on the
agent's own machine. A protected environment always refuses one.

## What the user sees

- The slowest functions by own and total time, the functions holding the most memory, a flame graph
  for each, and the files to download.
- A heap snapshot is a download only. Lab does not open it.
- A missing or failed recording gives its reason and never changes the outcome.

## Service side

The service offers start and stop, off by default and never public:

- `POST …/start` begins a recording. It ends by itself after the time Lab gives it, so a lost
  connection never leaves it running.
- `POST …/stop` returns the recording as the response body. Nothing is written to the service's disk.
- `POST …/heapsnapshot` streams a snapshot.

One recording of each kind at a time. Node.js first, with V8's own formats, and Go's `pprof` later.
The guide `guides/profiles.md` has the example.

## Lab side

1. **Suite:** optional paths for the recordings, with the same address rules as target sampling.
2. **Run:** which recordings to make, stored with the run.
3. **Engine:** start before the load, stop after it, before the cooldown readings. The snapshot comes
   last. Every call has a time limit.
4. **Storage:** result files inside the run's output budget, each with its own size limit. A file over
   its limit is dropped and reported, not cut short. A snapshot is removed by deleting its run (decided 23 December
   2026); single files are not deleted.
5. **Reading:** the chart worker parses profiles with limits on size, nodes and depth, because the
   files come from outside. The page receives a prepared summary.
6. **API and MCP:** the summaries need the Read permission. Downloading a snapshot needs more than
   Read, and no MCP tool returns one.

## Not included

- Several copies of a service, and continuous profiling.
- Source maps. Bundled code shows its bundled names.

## Order

1. Measure on a busy Node.js service: the cost of each recording, and the file sizes for a 3-minute
   load. Choose the sampling intervals from that.
2. CPU and memory recordings, stored files and download.
3. Top functions, API and MCP.
4. Flame graphs and the comparison warning.
5. Heap snapshots.
6. `pprof` for Go.
