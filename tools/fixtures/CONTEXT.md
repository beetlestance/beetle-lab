# Synthetic backend peers

`backend-agent.ts` supplies task-owned private config and an explicitly unavailable
loopback agent for backend/compiled browser-controller tests. Shared contracts are
the only service dependency. No runtime daemon, user data or credential is used.
An unavailable fixture preserves unknown capacity; it does not fake readiness.

`worker-bundles.ts` is the test run's global setup: it bundles the journal and metadata workers
once per run from current source; fixtures copy that bundle into their own file-owned directory.

`dom-wait.ts` (setup file) raises testing-library's element wait to 5 s, so three parallel
files on a busy runner cannot fail a correct page; a missing element still fails.

`statement-counter.ts` counts the SQL statements one call issues (each run/get/all/iterate
and exec, BEGIN and COMMIT included), patching node:sqlite only for that call. The
statement-budget test (`app/test/storage/statement-budget.test.ts`) uses it to hold every
measured metadata worker operation to 300 statements.
