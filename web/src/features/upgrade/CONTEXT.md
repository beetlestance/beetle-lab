# Upgrade

Settings › Installation › Upgrade (`index.tsx`, opened at `/settings?view=upgrade`) reads
`getUpgradeStatus` on each visit and every 5 s while draining: release name or "development
build", metadata schema, the phase, the next-release-only rule, unfinished work and the
backup's lower bound against free space the agent reported (unknown free space never claims
it fits). `controls.tsx` drives the phase: Prepare upgrade starts a drain after confirmation,
Cancel upgrade lifts it, a drained installation shows the host swap commands
(`drainedCommands`), and a fenced one offers Activate for its operation. Each control shows
the status it returns; a conflict says the upgrade moved on.
Blocked (`blockers.ts`, `blocked.tsx`): each reason the upgrade cannot go on, with a link to
where it is resolved: unfinished runs, exports, uploads and removals while draining (Workspaces),
not enough free space for the backup (Shared capacity) and unknown free space (Engines, the
agent). Host commands appear only when nothing but an unknown-space check remains.
While draining, the unfinished-uploads reason lists each upload still `staging` by workspace
(`staging.ts` walks listOrganizations, listWorkspaces and listInputs, 100 per page, at most
10 pages each, saying when it stopped short) with Discard (`discard.tsx`): a confirmation, then
`deleteInput` at the listed version. Success is a toast (the list may go with the reason); a
409 says the upload changed and nothing was discarded; a 503 `upgrade_pending` says only a
staging upload can be discarded and nothing can under the fence.
"Check for upgrade…" explains that the installation never looks online (only the browser's optional
daily check does) and names the host command. Update notices hosts the per-browser "Check for updates"
opt-out from ../release-notice.
`watch.tsx` wraps the ApiClient in App and flags the first `upgrade_pending` refusal;
`UpgradeBanner.tsx` in the shell then explains the pause and links here. The watch also records an
announced upgrade (a draining or fenced status read, or a refusal); a backend that stops
answering after it is offline for the upgrade. Upgrading (`offline.tsx`, around the shell's
Connection lost and paused banners): "Beetle is offline for the upgrade", status reads with
backoff (2, 4, 8, 15 then 30 s), "Still offline" naming `setup upgrade status` after 10 minutes;
only a serving backend's reply ends it, never a success claim. This screen keeps the last status read
while disconnected.
`announced.ts` keeps the announcement in sessionStorage (`beetle.upgrade.announced`: operation,
phase, offline start; strict parse, 256 chars), so a reload while Beetle is stopped shows the
same offline/"Still offline" copy on the session card instead of "Beetle is not answering". A
serving backend's draining or fenced status sets it; open or activated clears it only for a
different operation or none. It never says how the upgrade went. States still to come
(Awaiting activation, Rolled back) slot into the phase map in `controls.tsx`. Refused actions
show the upgrade message from `app/errors.ts`, which never treats it as an unknown outcome.
Stop, backup and swap stay on the host: `docker compose run --rm setup upgrade prepare|status|activate|rollback`.
Check: vitest run web/src/features/upgrade.
