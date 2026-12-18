# Offline image upgrade

`index.ts` is the explicit host entry (`setup upgrade [prepare|status|activate|rollback]`).
One operation per process; services must be stopped. Normal replay never re-pins:
`src/selection.ts` reports `upgrade_required` when only image identities moved.

`apply.ts` prepares: for an S3-bound installation, first the store preflight (`store.ts`: the
marker read, `store_unreachable` or `binding_changed artefact_store`, decision 044); both startup
leases (`quiescence.ts`), named offline blockers (a recorded release below the floor `upgradesFrom`
or above this one, or stores whose schemas lie outside the floor's to this release's,
`src/release.ts`, decision 043; Docker containers, metadata and Journal cold inspection, where
unfinished input uploads are carried across rather than blocking; a pending origin change,
`origin_change`, read from `originDirectory`), free space (`space.ts`, decision 071: copy plus 10 %,
at least 256 MiB, else `insufficient_space`), receipt `backing_up`, sealed copy (`backup.ts`), then
recorded steps in `steps.ts`: one atomic selector commit of new pins plus `upgradeFence`, the
numbered steps of the other persisted formats (`state.ts`: each format's stage, floor and steps;
Rule 1 of decision 043), Journal profile approval, metadata migration; then, with the leases
released, `check.ts` runs the health check (`health.ts`: probe rounds, injectable timing;
`candidate.ts`: the Compose agent and backend from the candidate images in the setup container's
network namespace, the backend with setup's store environment) and only a pass writes
`awaiting_activation`; a failure rolls back automatically. PostgreSQL metadata: `metadata-schema.ts` (P7: a schema copy, or without `CREATE` the bound schema in place, recorded first as the receipt's `metadataPath`; results add `metadataRollback`, decision 067). Until the selector commit the root is untouched, so a resume retakes the backup.

`receipt.ts` owns the closed host receipt in the private `upgrade/` directory beside
the root; terminal receipts are archived under their operation directory: a rollback's as it
ends (the restored release must find none), an activated one when the next upgrade starts.
`readLastUpgrade` (`host-record.ts`) finds an archived rollback through the host record.
`files.ts` owns private no-follow files, fsynced renames and the `upgradeNative`
fault seam used by tests. Activation clears the fence; `rollback.ts` (before activation
only, for the administrator or a failed check) restores the sealed copy beside the root and
swaps it in with two renames, and records `recovery_required` with failed step and cause when
there is no way back. A failure a later outcome replaces moves to the receipt's `history`
(`superseded`, at most four). The backup's `bootstrap.sqlite` is never restored: nothing writes
it after installation. Setup never starts the previous release; `../compose/previous.ts` names
the command (`restore`) that does.

`host-record.ts` writes the record the backend reports in `getUpgradeStatus`
(`<data>/backend/upgrade-host.json`) at `awaiting_activation`, at activation and into the
restored root after a rollback. The backend reads the fence through `app/src/bootstrap/upgrade-fence.ts`.
Contract: docs/system/contracts/upgrade.md. Focused checks: `tools/install/test/upgrade-*.test.ts`,
`app/test/bootstrap/upgrade-fence.test.ts`, `app/test/storage/upgrade-schema029.test.ts`, `app/test/storage/upgrade-carried-inputs.test.ts`.
