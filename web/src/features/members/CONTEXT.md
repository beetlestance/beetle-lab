# Members

Decision 100: the Members page of one organization (`/organizations/:id/members`), for its Admins, the Owner and
installation Admins (`useAccess().administers`). A role on the whole organization is chosen in RolePicker with what each
role may do; "Chosen workspaces" opens WorkspacesDialog, which takes the organization's role away and gives roles on
single workspaces. Changes are deltas: only what the person changed is sent, so a workspace that is not on screen, or a
list cut by the server, never loses a role. AddMember asks for the exact email and shows one answer for every person who
cannot be added; service accounts are listed there only for the Owner and installation Admins, because only they may read
the installation's accounts. An organization's Admin sees other Admins as fixed. The store checks all of it again.
Writes go through ../access/useAccessAction.
