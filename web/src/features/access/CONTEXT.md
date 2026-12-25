# Access management

Decisions 077 and 100. The installation's views, for the Owner and installation Admins (`useAccess().canManageAccess`):
Settings / Installation views Users, Service accounts and Audit (AccessViews in index.tsx, rendered by ../settings).
Users: installation role, "No access yet", Give access (a role on an organization, GiveAccess.tsx), Disable/Enable and
Transfer ownership (Owner only, type the email or name). Service accounts are registered here (name, description,
subject, client id) with a "seen but not registered" list that prefills the form; the identity provider issues their
tokens, Lab issues none. "Protected runs" (ProtectedRuns.tsx, decision 094) chooses the protected environments an account
may run. Audit is cursor-paged, 50 at a time, and says how many days entries are kept (dec. 101).
The workspace Access tab (WorkspaceAccess, route `.../workspaces/:id/access`) is for the organization's Admins: roles on
that workspace, beside the role each person has from the organization, which ../members changes.
Role names and what each may do are in format.ts. Every write goes through useAccessAction (busy, the server's own
refusal text, refresh of the listed reads) and risky ones through ConfirmAction. Times use the person's locale.
