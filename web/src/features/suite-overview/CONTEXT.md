# Suite overview context

Overview, LoadShape and StartRun render an already-loaded saved revision. `plan.ts`,
`details.ts` and `changes.ts` are bounded literal projections of the k6 config: no
compiler, secrets or request bodies. Executor labels share lib/k6-executors.ts. The target shows its origin only, and input names
come from at most 16 cached getInput reads.
RecentRuns makes one indexed suite-filtered listRuns read (limit 5). Errors stay unknown
and nothing polls. StartRun reads workspace settings and submits createRun through
execution-request and runs/useSubmission. CPU and memory are not fields and are not sent (decision 036:
Beetle sizes them); the facts say so. A limit field changes only for this run, and
untouched fields keep their exact API values. Bytes show in decimal GB, as in Settings;
a value outside the settings range is flagged on its field ("Over budget…") and Start
run stays disabled until it fits. The optional note is captured in the
same createRun body, persisted atomically and frozen during unknown-outcome replay;
there is no second note mutation. start-run.css owns the 620 px dialog/phone sheet.
Length, budget and target share one facts list; settings supply real limits.
`SizeVerdict.tsx` says before start that the size refuses the run, or that its chart history will end early, with `sizeLimits` (contracts `run-plan`), the
server's rule: from the preview's `sizeProblems` in an environment, else from the saved revision (`planned.ts`).
`RecordingChoice.tsx` offers a heap snapshot in an environment by its preview's `snapshotRefusal` (dec. 098), read from the preview that is
asked without the recordings, so clearing the choice asks nothing again; while it loads or after it failed none is offered.
Suite controls preserve read-only access: no run, metadata or revision mutations.
Tests: plan.test.ts (projection, budget, time copy) and ui.test.tsx (recent runs, scope).
