# Upgrade

Settings › Installation › Upgrade (`index.tsx`, `/settings?view=upgrade`) reads `getUpgradeStatus` on each visit
and every 5 s while draining: release or "development build", metadata schema, phase, the one-step path from
`releases.floor` (decision 043), unfinished work, backup lower bound against free space (unknown never claims it
fits; with `preChecks` the space check, margin included, replaces it). `controls.tsx` drives the phase map: Prepare
drains after confirmation, Cancel lifts it, drained shows the host swap commands, fenced offers Activate. Each
control shows the status it returns; a conflict says the upgrade moved on.
Blocked (`blockers.ts`, `blocked.tsx`): each reason with a link to where it is resolved —
unfinished runs, exports, uploads, removals while draining (Workspaces), not enough space
(Shared capacity), unknown space (Engines). Host commands appear once only an unknown-space
check remains. `panel.tsx`: header row (title, one-line summary), body, actions in a footer at
the bottom right, never centred beside a list. Each reason is a `<details>` row ("2 runs not
finished"); one or two start open. Per-item lists (`scroll-list.tsx`) are a labelled, focusable
region of at most 240 px with "K of M shown"; over 8 items a dialog ("Review 37 uploads").
Staging uploads (`staging.ts`: organizations → workspaces → inputs, 100 per page, at most 10
pages each, saying when cut short) each have Discard (`discard.tsx`): confirm, then
`deleteInput` at the listed version; success is a toast, 409 and 503 `upgrade_pending` each say why nothing was discarded.
Check for upgrade (`check.tsx`, `useReleaseCheck`) asks GitHub's latest release now, even with
Check for updates off; a polite live region shows the last check: up to date, newer (notes link,
path left to them), Couldn't reach GitHub with the last success, or none. Prepare is primary only
when a newer release is known, else a quiet "Upgrading from a downloaded release?" link. Update notices hosts the per-browser opt-out from ../release-notice.
`watch.tsx` wraps the ApiClient in App (`app/reply-watch.ts`, shared with ../storage-stall): the first `upgrade_pending` refusal raises
`UpgradeBanner.tsx`; a backend that stops answering after an announced upgrade (draining or
fenced read, or a refusal) is offline for it. `offline.tsx` (around the shell's Connection lost
and paused banners): "Beetle is offline for the upgrade", status reads at 2, 4, 8, 15 then 30 s,
"Still offline" naming `setup upgrade status` after 10 minutes; only a serving backend's reply
ends it, never a success claim. This screen keeps its last status while disconnected.
`announced.ts` keeps the announcement in sessionStorage (`beetle.upgrade.announced`: operation,
phase, offline start; strict, 256 chars) so a reload while stopped shows the same copy on the
session card; open or activated clears it only for a different operation or none.
Host record (`host.ts`, `host-panels.tsx`, from `status.host`): Awaiting activation (fenced, same
operation: from → to, the four health checks, backup path, rollback command, Activate), Activated
with its health, Rolled back (open: cause in plain words, an administrator's rollback gives the
first earlier failure, failed check, pause lifted, the static `restore` command; Prepare stays
below), Recovery required (step, cause, fix-forward `rollback` or `activate`). Optional
`host.history` adds a "What went wrong" chain. Codes appear only in a Details row.
Pre-checks (decision 071; `pre-checks.ts`, `pre-checks-view.tsx`), open or draining: release floor (installed vs the
newer release's floor, read as Prepare opens, `useTargetFloor`), space and metadata from `status.preChecks`; unknown never passes.
Host steps: `docker compose run --rm setup upgrade prepare|status|activate|rollback`. Check: vitest run web/src/features/upgrade.
