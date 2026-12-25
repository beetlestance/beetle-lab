# Settings

Penpot "Settings", "Settings / Installation", "Settings / Installation / Capacity",
"Settings / Workspace" and "Settings / Loading". Inputs: validated installation,
organization or workspace scope and the required ApiClient.
Workspace scope renders inside the workspace frame (hidden h2, one-line intro, no level tabs); installation and
organization render inside SettingsFrame (Frame.tsx: h1, description, ScopeTabs stay mounted
while the level or `?view` below dissolves). The chooser picks an organization only.
Decision 036: no CPU or memory budget or ceiling rows; an organization shows its `capacity`
CPU and memory rows (inherit allowed, maximum the shared pool). Rows (`model.ts`) show each value in a display unit (`units.ts`: min, GB, CPUs; exact
BigInt conversion, never truncated) with where an inherited value comes from ("Inherited from …"); a value set at the level
itself carries no label. Scoped levels offer Inherit instead (explicit null) for values set
there, showing the leaf's `inherited` value ("If inherited: 0.5 GB from installation";
drafted: "Will inherit 0.5 GB from installation, not saved yet"); the installation has no inheritance and adds the administrator name (031),
shared pool and per-run ceilings, with host facts from `getInstallationStatus` (035) and the
engines' slow-storage notice (`../engines/storage-slow.tsx`).
Pool memory/CPU rows add the measured `pool.limit` (`PoolLimit.tsx`). With an agent `pool.policy`,
`RuntimePool.tsx` changes CPU and memory for runs in one action (`apply-pool.ts`: `requestRuntimePool` when the values
do not fit the adopted pool, then the settings patch; one request ID per intent and step); without one the note links the change-capacity guide.
Unsaved changes (`useSave.ts`) live in the query client under `settings-draft`, so a
level keeps its draft when left; the level tab shows the count. `patch.ts` turns the
draft into one PATCH: changed leaves for scoped levels, complete groups for the
installation. Out-of-range and malformed values block Save before transport; the error
replaces the row's origin line and names where a maximum comes from (`limits.ts`: budget →
installation per-run ceiling, pooled ceiling → shared pool) with a link to raise it.
A refused save (`refusal.ts`) is placed on its row from ApiError field paths (`/values/…`,
`/overrides/…`, with the field's plain reason), or on the only drafted value; the save bar
says why and Save waits for an edit.
Save sends one request ID; only an unknown outcome offers "Retry identical request" (banner);
editing starts a new save. A 409 opens "Changed elsewhere" and reads the level once more
(`conflict.ts`) to show each drafted value as "yours …, now …"; Reload shows that read, keeps
the draft, and the next save uses the new version. No "a moment ago": settings carry no save time. Parent saves invalidate descendant settings.
Names come only from namespace data already cached; no read just for a label.
Installation adds an Upgrade view (`?view=upgrade`, ../upgrade) and, for the Owner and installation Admins only, the access views Users, Service accounts and Audit (`?view=users|service-accounts|audit`, ../access, decision 077). An organization's Admin edits its level and its workspaces' (all but the organization's capacity rows); everyone else reads Settings without edit controls or retention/retire panels. Workspace retention
controls are in ../retention; Retire workspace is in ../namespace-deletion.
Check: vitest run web/src/app/settings*.test.tsx web/src/features/settings.
