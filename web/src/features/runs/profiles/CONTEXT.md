# Run profiles

`RunProfiles({run})` renders nothing unless the run chose recordings. It reads getRunProfiles
for the active attempt and polls only while a summary is `pending`. Function names and URLs
come from the tested service and are rendered as text. Downloads are native artifact links.
A summary's `flame` is drawn by FlameGraph.tsx (placement and keys in layout.ts): callers
above callees, one frame in the tab order, arrows to move, selection to widen.
A recording's `format` (v8 or pprof) picks the wording, the legend and the download's name.
The summary is built by the chart worker; see app/src/domain/profiles/CONTEXT.md.
