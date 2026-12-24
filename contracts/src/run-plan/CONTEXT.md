# Run plan

Pure reading of a k6 suite configuration before a run: `planLoad` (length and highest
rate, also used by environment limits), `planNeeds` and `estimatePlan` (what the run
should reserve, decision 036) and `sizeLimits` (time and output, with the refusals).
The server's start and preview and the run dialog use it, so they cannot differ.
