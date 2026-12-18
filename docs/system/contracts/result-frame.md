# Result frame and traffic headline

Status and severity titles use authoritative Run state. Passed phone titles lead
with the recorded average when rate and duration are known. Traffic wording uses
one ready metric overview when available, including null values; it never fills
missing overview fields with values from the history index. Without a ready
overview the existing indexed summary remains the fallback. Native SLO verdicts
and saved limits retain their own bindings. No new read is introduced.

Whole-run RPS is labelled as an average over the measured duration, not a steady
rate maintained throughout every phase. Percentile estimates retain approximate
wording. Missing duration, rate, percentile or failure ratio remains unknown.

The frame separates title/actions from a full-width sentence. Section navigation
keeps real hash anchors, follows external/native hash changes, marks its selected
location and calls the existing lower report-tab selector when required. A plain
click glides to the section (instant under reduced motion) and focuses it. It adds
no reading or mutation ownership.

Desktop notes live below the title; phone notes join the lower disclosures.
A missing writable note offers Add a note; restored history offers no writes.
The run-note classes are distinct from the engine-result panel's diagnostic note
styles. Note edit stamps and explicit conflict choices follow
[authoring](authoring.md#run-notes), with frozen drafts and receipt-only replay.
Legacy timestamps remain unrecorded; restored views have no note controls.

Source browser checks do not prove packaged/native delivery or whole-family
visual acceptance. Phone disclosures now cover What happened, Target runtime,
Artifacts, Notes and Diagnostics in both display and keyboard order. More run details holds Report, additional charts
and the saved script, and a direct hash opens both disclosure levels. Disclosures
mount their readers on first open and retain visited children. The verified target report stays ready across desktop and phone. The single Notes owner
survives collapse and resize, including unresolved identical-replay saves. Hashes
open the addressed section. Phase comparison keeps its target and Back control
visible. Phone endpoint columns put p95/failed first and keep them visible while other
columns scroll in a named keyboard region. Desktop order, filters and exact
source values survive resize. Phone endpoint names stay on one line with ellipsis
for long paths; the full name remains the row label. Nulls and zeros remain distinct.
Phone summary leads with average rate, p95 estimate, failure ratio and total
requests from one accepted source. Other measurements stay in expandable details;
partial-coverage warnings remain visible. Legacy/pending history keeps four explicit
unknown figures, never invented zeros. Desktop summary stays unchanged.
On desktop, Run again ([retryRun](run-retry.md#web), terminal runs only) leads the result actions. Failed results group it with status, export
and pin. Compare, Download, Refresh and Delete remain available under More actions.
Phone titles use 34 px tokens,
and Compare and Download precede Run again and Pin. Export script… sits before Pin.
Refresh and permitted deletion remain reachable under More actions. Phone context
uses a stored finish time when present. The compact whole-run chart shows three
time labels, preserves source points, gaps and bounds, and displays readings on hover. Sampling and
coverage details remain expandable, with partial-source coverage in the summary.
Advanced target details retain explicit Reload through the same bounded owner;
a failed reload hides previous charts. Whole-family and packaged proof remain open.

Result-detail failures offer an explicit read-only retry, separate from Refresh run.
Its pending control stays disabled; reads never retry automatically. Suite and
revision metadata share one original/four-waiter admission, separate from the same
bounded metrics lane so archive reads cannot hold up lightweight details.

An incomplete run whose chart and overview reads confirm a missing archive
shows one explanation in place of chart and endpoint sections. The report,
diagnostics and artifact tabs retain their usual publication checks. Diagnostics
shows a clean-exit summary only with a recorded exit code of zero and a complete
verified warning capture with no warnings or discarded segments.

An incomplete result can display whole-run figures from the verified native k6
summary. They carry native provenance, with endpoints absent when no verified archive exists. Charts may use
recovered observations when available. Threshold readings remain visible without a
run-level pass or fail label.
For a stopped run, accepted partial threshold measurements use Not judged.
Missing figures stay unavailable and the recorded test duration is shown only
when provided by the accepted source. Positive durations below one second
are shown in milliseconds. Positive sub-millisecond latency estimates stay
distinct from zero in Results and endpoint measurements.

A restored Results view links back to the live installation when the history
viewer has a configured live origin. The link suppresses the viewer referrer.

## Recovered observations

For a cancelled or errored run without a published chart archive, Results calls
`getRunStoppedHistory`. One metadata transaction checks the workspace, current
attempt, deletion status and final source or absence receipt. It returns at most 2 MiB of
verified checkpoint observations, or its [chart worker](chart-worker.md) state: `pending`, `ready` or `failed` with
one reason. The same read works in a restored viewer. A run without a job or earlier observation returns `not_found`.
Results asks again about every 3 s while pending and states each failure reason once, without a retry. Other read failures offer a retry.
A confirmed absent engine result does not offer another result check when
the stopped-history read has already resolved.

The charts label the time origin and coverage. They display retained metric
windows and target readings, with gaps and unavailable values preserved.
Published target reports take precedence over the recovered target samples. The
overview switches between p95 latency and request rate for the same windows.
They carry no whole-run totals, threshold verdict, endpoint summary or archive.
When a stopped attempt has neither an archive nor retained observations, Results
explains the missing measurements directly. Pending reads and errors retain
their retry controls.

## Results after a resource stop

When only a checkpoint survives, Results states its retained-window endpoint in
UTC and the number of shown windows. The chart begins at the first retained
window. Endpoint observations use the final retained window and preserve
unknowns. These measurements leave whole-run totals and the stop instant unknown.

What happened and Diagnostics lead an errored or unjudged run with one cause line,
then fact rows with recorded codes in monospace. The cause uses only the run reason,
engine result, metric overview and the timeline's `runtime.exited` and sampled memory
peak: a memory stop states the budget and peak; every request failing with a 0 ms
longest request reads as no response, so no check could be evaluated. While live
figures stall, a peak within 2% of the budget or an exit record names the engine stop.
Diagnostics passes the overview's dropped iterations to Warnings: drops with no logged
insufficient-VUs record never read as a clean run, and VU guidance becomes a lower bound.

Runner pressure (`runner-pressure.ts`) judges the load generator, not the target, from
the same timeline query: `timeline/cpu-load.ts` folds consecutive execute-phase
`resource.summary` CPU counters into constant-space 50-millicore rate buckets (phase
change, null counter or reset breaks the chain). Intervals under 10% of the run's CPU
budget are idle and excluded. At least 10 s of active time at or above 90% of the
budget for half of it is starved: a warning banner below the header says latency is
overstated. A sampled memory peak of 85% of the budget warns unless the run stopped
at `memory_limit`. Diagnostics always lists the Load generator facts. A [set-aside](set-aside.md) Run adds the warning
"This run was set aside" below the summary sentence; outside read-only sessions it offers "Check again and clear…" with a confirmation, and shows a refusal's reason.

## Anchors

| Code                                                 | Reviewed       |
| ---------------------------------------------------- | -------------- |
| `web/src/features/runs/result/headline.ts`           | `17a82edc2afd` |
| `web/src/features/runs/result/SectionNav.tsx`        | `4c1fcfbcfdd0` |
| `web/src/features/runs/result/ResultHeader.tsx`      | `086e5075cf03` |
| `web/src/features/runs/result/RunNote.tsx`           | `77d15ea26068` |
| `web/src/features/runs/result/PhoneDisclosure.tsx`   | `476db0bf7a25` |
| `web/src/features/runs/result/phone.css`             | `f760b964db68` |
| `web/src/features/runs/result/ReportTabs.tsx`        | `8ed9dc86f4c4` |
| `web/src/features/runs/result/EndpointTable.tsx`     | `992cc7cfab59` |
| `web/src/features/runs/result/overview.css`          | `3412cd086c3d` |
| `web/src/features/runs/result/PhoneSummary.tsx`      | `68d10e26b948` |
| `web/src/features/runs/result/RecordedCharts.tsx`    | `e4133b111f7a` |
| `web/src/features/runs/result/charts.css`            | `16f39f9e223b` |
| `web/src/features/runs/result/index.tsx`             | `b7c82931b49c` |
| `web/src/features/runs/result/ResultReadProblem.tsx` | `acab58611569` |
