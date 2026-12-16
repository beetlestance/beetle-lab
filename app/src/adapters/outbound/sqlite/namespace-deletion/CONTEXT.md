# Namespace deletion
One BEGIN IMMEDIATE owns exact receipt replay, scoped version/quiescence, marker
funding, transition and acknowledgement. Every failure rolls back all work.
Folders are empty-only; an organisation with only retired workspaces is retired (migration 030). Workspace retirement deletes its run_pins
rows before the marker sets retired=1 (decision 056) and retains contents, root/settings,
receipt/history/custody originals; no native file effects here. Byte reclamation of every
Run and input is ../retired-reclaim through ordinary deletion intents (decisions 034, 056).
preview.ts: one read snapshot of a visible workspace's counts and reclaimable bytes
(`getWorkspaceRetirementPreview`), validated; tests app/test/storage/retirement-preview.test.ts.
Permanent 2048-byte markers fence entity/root/settings identity reuse; no refund.
workspace-retirement owns visibility, mutation replay fences and busy predicates.
Tests: app/test/storage/namespace-deletion*.test.ts, workspace-retirement*.test.ts.
