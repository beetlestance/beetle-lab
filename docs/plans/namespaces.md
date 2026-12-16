# Reclaiming what retired workspaces still hold

Status: proposed on 16 December 2026, awaiting the [open questions](#open-questions). It covers the
backlog row **Namespaces**: Runs and published inputs of retired workspaces that
[decision 034](../decisions/034-retired-namespace-reclamation.md) leaves charged. N1 is built (tests
only). Paths and counts come from reading `6961d2b7`.

## What the code imposes

- **One sweep, one predicate.** `app/src/adapters/outbound/sqlite/retired-reclaim/` (4 files, 208
  lines) walks `workspaces_page`, then `runs_page` inside a retired workspace, and begins the ordinary
  deletion intent for each Run that passes `reclaimableSql` (`candidates.ts`): terminal, no intent, no
  `run_pins` row, no `run_notes` row, exactly one attempt, no `export_jobs` row on the attempt or its
  queue order. `index.ts` then needs positive custody (`captureFacts`) and a funded cleanup control
  (`requireCleanupControl`). The runtime lane is `application/output-deletion-runtime/reclaims.ts`
  (59 lines, at most 32 intents a turn, 30 s idle). Tests: `app/test/retired-reclaim/` (4 test files)
  and `app/test/output-deletion-runtime/reclaim.test.ts`.
- **Settlement already purges notes.** Migration 047 lets only the settlement purge of a Run delete
  its `run_notes` row and `history_note_grams` postings. Retention (`app/src/domain/retention`) and
  explicit deletion already remove noted Runs; only the reclaim sweep still skips them, by policy
  (047's own comment says so). Decision 034's reason, "settlement cannot purge them today", is gone.
- **Retried Runs are not a class.** Since [decision 050](../decisions/050-retry-is-a-new-run.md) a
  retry is a new Run with `retryOf` in its immutable snapshot; the source keeps its one attempt. The
  only attempt insert in `app/src` (`sqlite/runs.ts`) writes ordinal 1, as it did in the first release
  (`v2.0.1`). The sweep never reads `retryOf`, so a retried source and its retry are both reclaimed
  today; afterwards `retryOf` names a Run that reads as not found, as [run retry](../system/contracts/run-retry.md#reads)
  already says. `retryRun` refuses a retired workspace (404) and a Run with an intent
  (`cleanup_in_progress`) in the same `BEGIN IMMEDIATE`; retirement refuses while a retry is unfinished.
- **Export-linked Runs cannot exist.** `execution_orders.attempt_id` is unique and carries a purpose;
  `run_execution_order` (migration 015) binds a Run's attempt to a `performance` order and
  `exports_insert` (`export-jobs/guards.ts`) binds an export to a `standalone_export` order with its
  own attempt. The sweep's export probes are a guard that mirrors migration 024, not a population.
  Export jobs of retired workspaces are the separate **Exports** backlog row.
- **Legacy Runs cannot come from a release.** Every release since `v2.0.1` (schema 47, the floor in
  `package.json` `beetle.upgradesFromSchemas`) reserves the 65,536-byte cleanup control in the same
  transaction as the Run (`reserveCleanupControl`). An unfunded Run exists only in a pre-release
  database. The retirement lane can already top one up (`retirements.ts` `reserveControl`).
- **Pins are guarded in SQL.** Migration 033: `run_pin_delete` refuses inside a retention frame or a
  retired workspace, `run_pin_removal_guard` refuses any intent for a pinned Run; at most 256 pins per
  workspace (`RUN_PIN_LIMIT`). Pins advance the retention epoch. Releasing one under retirement needs a
  migration.
- **Inputs.** `input_blobs` rows of a retired workspace are published, failed or deleted (retirement
  refuses unfinished intake). Each is at most 8 MiB plus 65,536 bytes of metadata charge. Deletion
  (`sqlite/inputs.ts` `control`) refuses `usedByCount != 0` with `protected_dependency`; revision pins
  (`revision_input_pins`) are permanent because revisions are never deleted. Migration 028 fences only
  INSERT under retired scope; the public fence is `workspace-retirement/public.ts`
  (`requireVisibleMutation`) in `store.ts`. `bootstrap/input-maintenance.ts` finishes `deleting` rows.
- **Docs at their limit.** `storage`, `inputs`, `retirement` and `outputs-settlement` contracts are at
  220 lines; `namespaces.md` is at 87, so new text goes there. Decision 034 is at 74 of 80 lines, so a
  change of rule is a new decision record that amends it.

## Options

| Class                          | Options                                                                     | Trade-off                                                                                    |
| ------------------------------ | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Retried, export-linked, legacy | (a) keep the guards, drop the classes from the backlog; (b) widen the sweep | (a) costs nothing; (b) adds code for rows no release writes                                  |
| Noted Runs                     | (a) reclaim; (b) keep skipping                                              | (a) one predicate, no migration, matches retention; (b) a note keeps bytes nobody can read   |
| Pinned Runs                    | (a) keep forever (034); (b) release at retirement; (c) explicit release     | (a) stranded ≤256 Runs per workspace; (b) silently overrides a keep; (c) a migration and API |
| Unpinned published inputs      | (a) reclaim through input deletion; (b) keep                                | (a) private Begin, no schema change expected; (b) up to 8 MiB each, forever                  |
| Revision-pinned inputs         | (a) keep; (b) retire revisions first                                        | (b) touches suites, receipts and history FKs for little value                                |
| Failed inputs                  | (a) keep; (b) reclaim                                                       | custody is unknown; the input contract keeps the charge until explicit deletion              |

## Recommended design

Keep decision 034's mechanism: nothing new deletes rows; every reclaim is an ordinary intent that
settles through the existing lanes. Narrow the backlog to the three real classes (noted, pinned,
inputs). Reclaim noted Runs and unpinned published inputs automatically. Release pins only by an
explicit, receipted installation-scope request, never as a side effect of retirement. Leave
revision-pinned and failed inputs charged, and say so in the decision.

## Slices

Migration numbers and any `contracts/` or `.github/workflows/` change go through the coordinator.
CI is one `ci.yml` pull-request run (about 11 minutes in recent runs) unless stated.

### N1. Evidence for the empty classes (built; S, tests only)

- `app/test/retired-reclaim/classes.test.ts`: a retried source and its retry are each one-attempt
  Runs and both get intents in a retired workspace; SQL refuses an export job (or a
  `standalone_export` order) bound to a performance Run's attempt or queue order.
- Persisted state, contracts, API: none. Qualification: none. Time: agent 1 h, CI one run.

### N2. Reclaim noted Runs (S, about 60 lines)

- Decision: a short record amending 034 (noted Runs are reclaimed; review trigger met by 047).
- Code: drop the `run_notes` probe from `reclaimableSql` and its comment. Migration 047 stays as is
  (Rule 2); it already allows the purge.
- Persisted state: none. 047 is the schema; no migration step, so no new upgrade-chain test.
- Contract: `namespaces.md` (skipped classes), decision 020 consequences line, `retired-reclaim/CONTEXT.md`.
- Tests: in `source.test.ts`, a noted Run reclaimed through files, ACK and settlement, with
  `run_notes` and `history_note_grams` rows gone and `foreign_key_check` empty; `sweep.test.ts` keeps
  pinned skipped and now expects the noted Run begun; the indexed-probe plan test still passes.
- Qualification: none (no wire or agent change). Time: agent 2–3 h, CI one run.

### N3. Reclaim unpinned published inputs (M, about 400 lines)

- Decision: amends 034's "published inputs are not reclaimed" for `usedByCount = 0` only.
- Code: new `sqlite/retired-reclaim/inputs.ts`: a keyset over retired workspaces, then input IDs, that
  begins the existing `published → deleting` transition with a request ID derived from the input ID
  (like `reclaimIdentity`), bypassing only `requireVisibleMutation`. It skips inputs held by
  `export_input_pins`, which `export_input_retained` (`export-jobs/guards.ts`) refuses anyway. The runtime alternates it with the Run sweep in `reclaims.ts` under the same
  32-row budget; `input-maintenance.ts` removes the bytes and releases the charge.
- Persisted state: none expected. First step of the slice: prove no trigger refuses the UPDATE under
  retired scope (migrations 028, 032, 044). If one does, the fix is a numbered migration (frame
  function exception) with its own test from schema 47 and `upgrade-chain.test.ts` still green.
- Contract: `namespaces.md` (inputs paragraph). No public API change.
- Tests: retired workspace with pinned, unpinned, export-pinned and failed inputs (only unpinned
  begins); replay with the same derived ID; a live workspace is untouched; charge released only
  after `deleted`; bounded pages and indexed plans; restart mid-deletion finishes through maintenance.
- Qualification: none. Time: agent 1–1.5 days, CI one or two runs.

### N4. Explicit pin release for a retired workspace (L, about 900 lines)

- Decision: amends 034's pin rule: a pin outlives retirement until an installation-scope request
  releases the pins of one retired workspace; nothing releases them implicitly.
- Persisted state: next migration (reserve; 049 today): replace `run_pin_delete` so a delete under
  retired scope is allowed only inside a statement-scoped `retired_pin_release_active()` frame bound
  to that workspace, plus a receipt row. Tests: the migration from schema 47 in
  `app/test/storage/upgrade-chain.test.ts`, trigger refusals outside the frame, other workspaces
  untouched.
- Contract and API (coordinator-owned): `GET /installation/retired-workspaces` (paged: name, retired
  time, pinned Runs and their charged bytes) and `POST /installation/retired-workspaces/{id}/pin-release`
  (`requestId`, receipt replay, `conflict` on a live workspace). JSON schemas in `contracts/api/v2`,
  generated client, `namespaces.md` and `public-api.md`. API only, no web screen.
- Tests: HTTP and storage replay, authorisation, bounded list, the next reclaim pass begins the
  released Runs and settlement refunds them.
- Qualification: `check:api` and contract tests in CI. Time: agent 2–3 days, CI two runs.

### D. Close-out (S)

Update `capabilities.md`, `CHANGELOG.md` and decisions 020/034 links; remove the backlog row and
delete this plan. Time: agent 1 h, CI one run.

**Order and size:** N1 → N2 → N3 → N4, about 1,400 lines and 4–6 agent days in total. Land N3 and N4's
migration before the Postgres baseline (P4 of [byo-store](byo-store.md)), so it is written once.

## Open questions

1. **Backlog wording.** Drop "retried, export-linked or legacy" from the row (N1 shows they are not
   populations). Recommended: yes; keep the guards.
2. **Noted Runs.** Should retirement reclaim a noted Run? Recommended: yes. Retention and explicit
   deletion already remove noted Runs; a note is a comment, not a keep instruction like a pin.
3. **Pinned Runs.** Keep forever, release at retirement, or release by explicit request? Recommended:
   explicit installation-scope request (N4); never an implicit override.
4. **Inputs.** Reclaim unpinned published inputs automatically? Recommended: yes (N3). Keep
   revision-pinned and failed inputs charged for good, and record that in the decision.
5. **N4 at all.** Build it now or only when stranded pinned bytes are material (decision 034's review
   trigger)? Recommended: build the list read first if budget is tight; it is also the measurement.
