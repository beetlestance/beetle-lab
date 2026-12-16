# Retiring a workspace removes everything it holds

Status: accepted on 16 December 2026, with these decisions: (1) the backlog row drops "retried,
export-linked or legacy", whose guards and N1 tests stay; (2) retiring a workspace removes
everything it holds: noted and pinned Runs, published inputs including revision-pinned and failed
ones, with no separate pin-release API, list route or automatic-versus-explicit distinction; (3)
the web confirmation shows what will be removed before the user confirms, through the smallest
backward-compatible read; (4) reclaim stays crash-safe and receipted through the existing chain,
recorded in [decision 056](../../decisions/056-retirement-removes-everything.md), which amends
[decision 034](../../decisions/034-retired-namespace-reclamation.md). It covers the backlog row
**Namespaces**. Paths come from reading `6961d2b7`.

## What the code imposes

- **One sweep.** `app/src/adapters/outbound/sqlite/retired-reclaim/` walks `workspaces_page`, then
  `runs_page` inside a retired workspace, and begins the ordinary deletion intent for each Run
  that passes `reclaimableSql` (`candidates.ts`). The lane is
  `application/output-deletion-runtime/reclaims.ts` (at most 32 intents a turn, 30 s idle).
- **Settlement already purges notes** (migration 047); only the sweep skipped noted Runs.
- **Retried, export-linked and legacy Runs are not populations.** A retry is a new one-attempt Run
  ([decision 050](../../decisions/050-retry-is-a-new-run.md)); an export binds its own
  `standalone_export` order; every release since the 2.0.2 floor funds the cleanup control with
  the Run. N1 proves the first two.
- **Pins are guarded in SQL** (migration 033): `run_pin_delete` refuses in a retired workspace, so
  pins must go before the retired flag is set, or through a migration for old retirements.
- **Inputs.** `inputs_identity` (044) refuses `deleting` while revision pins exist, and
  `export_input_retained` refuses it while export pins exist; both need a retired-scope exception
  (a numbered migration). `bootstrap/input-maintenance.ts` finishes `deleting` rows.
- **Docs at their limit.** `storage`, `inputs`, `retirement` and `outputs-settlement` contracts are
  at 220 lines, so new text goes to `namespaces.md`; decision 034 is near 80 lines, so the change
  of rule is decision 056.

## Slices

Migration 050 is this work's (Events' 049 lands before it and Execution's 051 after it). CI is
one `ci.yml` pull-request run unless stated.

### N1. Evidence for the empty classes (built, `2feb78cd`; tests only)

`app/test/retired-reclaim/classes.test.ts`: a retried source and its retry are each one-attempt
Runs and both get intents; SQL refuses an export job bound to a performance Run's attempt.

### N2. Retirement reclaims every Run and input (built, `dec4a9a2`)

- Retirement deletes the workspace's `run_pins` rows inside its transaction, before the marker
  sets `retired=1`; a refused retirement rolls it back.
- The sweep drops the `run_notes` probe, and first moves the retired workspace's published, then
  failed inputs to `deleting` with a request ID derived from the input, sharing the 32-row budget.
- Migration 050 (after the Events migration 049): `inputs_identity` and
  `export_input_retained` allow `deleting` under retired scope; old retired pins are released.
  Test from schema 47 in `app/test/storage/retired-workspace-migration.test.ts` and the upgrade
  chain; behaviour in `app/test/retired-reclaim/{everything,inputs,sweep}.test.ts`.

### N3. Retirement preview and confirm dialog (built, `5ab626aa`)

- `GET …/workspaces/{workspaceId}/retirement-preview` returns `WorkspaceRetirementPreview` (scope,
  Runs, pinned and noted Runs, suites, revisions, inputs, `reclaimableBytes`), generated with
  `generate:api` and `generate:contracts`, checked with `--check`.
- The web confirmation lists what is removed and says plainly that pinned and noted Runs go too;
  visual baselines updated.

### D. Close-out (S)

Decision 056, contracts, CONTEXT files, site docs and CHANGELOG are in N3's docs commit. After
merge: move the behaviour to `capabilities.md`, remove the backlog row and delete this plan.
