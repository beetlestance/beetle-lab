# Recordings (decision 084)

Public entry `index.ts`: `Recordings`, the CPU and memory profiles of one attempt. `start` posts
`<path>/start` with `maxDurationMs` and the sampling value before the load; `stop` posts
`<path>/stop` and keeps the reply body as the recording. Every call has its own time limit, no
redirect is followed, and the path appends under the target. The body is never parsed here: its first two bytes
choose the run file's name (V8 JSON or gzipped pprof).

Nothing throws: each recording ends as `recorded` or `missing` with one reason from
`@beetle/contracts/recordings`, and never changes the outcome. A body over its limit is dropped
whole (`too_large`). The attempt decides when to stop and writes the files.
