# Access management

Decision 077 (multi-user). Admin-only views, all gated by `useAccess().canManageAccess`:
Settings / Installation views Users, Service accounts and Audit (AccessViews in index.tsx, rendered
by ../settings) and the workspace Access tab (WorkspaceAccess, route `.../workspaces/:id/access`).
Users: installation role (Admin / workspace roles only), Disable/Enable, Transfer ownership (Owner
only, type the email or name), and the default role for new users. Service accounts are registered
here (name, description, subject, client id) with a "seen but not registered" list that prefills the
form; the identity provider issues their tokens, Lab issues none. "Protected runs" (ProtectedRuns.tsx,
decision 094) chooses the protected environments an account may run. Audit is cursor-paged, 50 at a time.
Every write goes through useAccessAction (busy, the server's own refusal text, refresh of the listed
reads) and risky ones through ConfirmAction. Times use the person's locale.
