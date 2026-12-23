# Profile summaries (decision 084)

Public entry `index.ts`: `summarizeProfile(kind, text)` reads a V8 `.cpuprofile` or
`.heapprofile`, and `summarizePprof(kind, bytes)` a Go `profile.proto` already unzipped. Both
return the leading functions by own and total value, and the call tree as a flame graph
(flame.ts): depth-first, without idle time, at most 1500 frames of 0.2% or more. The reply leaves
a graph out when two would pass the client's size cap (run-profiles). Pure; it runs in the chart
worker's child, never in the API process.

pprof (pprof.ts, pprof-tables.ts, pprof-wire.ts) is a small decoder of only the fields used: CPU
is `cpu/nanoseconds` with the `samples/count` column as the sample count, memory is
`inuse_space/bytes`. A location's inlined functions become frames of their own, and a function is
one entry wherever it appears, so recursion counts once. Self and total agree with
`go tool pprof -top`.

The file comes from the target, so it is hostile input: size, count and depth limits
(`PROFILE_LIMITS`), strings cut, lengths checked against what holds them, at most one parent per
node, no recursion on the tree. Over a limit is `limit`, anything unreadable is `malformed`.
