# Upgrade

Settings › Installation › Upgrade (`index.tsx`, opened at `/settings?view=upgrade`) reads
`getUpgradeStatus` on each visit and every 5 s while draining: release name or "development
build", metadata schema, the phase, the next-release-only rule, unfinished work and the
backup's lower bound against free space the agent reported (unknown free space never claims
it fits). `controls.tsx` drives the phase: Prepare upgrade starts a drain after confirmation,
Cancel upgrade lifts it, a drained installation shows the host swap commands
(`drainedCommands`), and a fenced one offers Activate for its operation. Each control shows
the status it returns; a conflict says the upgrade moved on.
"Check for upgrade…" explains that the installation never looks online (only the browser's optional
daily check does) and names the host command. Update notices hosts the per-browser "Check for updates"
opt-out from ../release-notice.
`watch.tsx` wraps the ApiClient in App and flags the first `upgrade_pending` refusal;
`UpgradeBanner.tsx` in the shell then explains the pause and links here. Refused actions
show the upgrade message from `app/errors.ts`, which never treats it as an unknown outcome.
Stop, backup and swap stay on the host: `docker compose run --rm setup upgrade prepare|status|activate|rollback`.
Check: vitest run web/src/features/upgrade.
