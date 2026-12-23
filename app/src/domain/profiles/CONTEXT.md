# Profile summaries (decision 084)

Public entry `index.ts`: `summarizeProfile(kind, text)` reads a V8 `.cpuprofile` or
`.heapprofile` and returns the leading functions by own and total value, and the call tree as
a flame graph (flame.ts): depth-first, without idle time, at most 1500 frames of 0.2% or more.
The reply leaves a graph out when two would pass the client's size cap (run-profiles). Pure; it runs in the
chart worker's child, never in the API process.

The file comes from the target, so it is hostile input: node, sample and depth limits
(`PROFILE_LIMITS`), strings cut, at most one parent per node, no recursion on the tree.
Over a limit is `limit`, anything unreadable is `malformed`.
