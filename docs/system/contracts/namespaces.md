# Namespaces

Organisations, folders and workspaces are deleted or retired by the backend alone; no
agent work is involved. Retained Run output is removed separately by
[retirement](retirement.md).

## Mutation refusals

Folder uniqueness is checked in the write transaction after scope, version and
placement validation; SQLite UNIQUE remains the final guard. A sibling collision
returns `conflict` with `fields: [{path: "/name", code: "conflict"}]`. Exceeding
8 levels (including moved descendants) returns `invalid_value` with
`fields: [{path: "/parentFolderId", code: "range"}]`. An active workspace name
already folded-equal in the organisation (create or rename) returns `conflict` with
`fields: [{path: "/name", code: "conflict"}]`; an organisation slug, `/slug` (sent only by the Owner or an installation Admin, else `forbidden`; an organisation's Admin changes its name). Other conflicts stay generic;
wrong owners stay `not_found`. Receipt replay runs before these checks. Only fixed
field paths/codes cross the worker and HTTP boundaries; no database text is echoed.

## Deletion and workspace retirement

Owned by `app/src/adapters/outbound/sqlite/namespace-deletion` and `workspace-retirement`.

| Target            | Rule                                                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Organisation      | Refused with `conflict` and reason `active` while any workspace is active. No workspace: removed. Only retired workspaces: retired, like a workspace, and its slug freed |
| Folder (non-root) | Empty only: no child, suite or input; root folder refuses. Non-empty: `conflict`, reason `not_empty`                                                                     |
| Workspace         | Retired: hidden; pins released; name, root, settings, history and receipts kept, its storage reclaimed later. Unfinished work: `conflict`, reason `unfinished`           |

### Refusal detail

A refusal with reason `active`, `unfinished` or `not_empty` carries `blockers`
(`NamespaceBlockers`), read by `app/src/application/namespace-deletion/blockers.ts`
through one bounded worker read (`getNamespaceBlockers`) after the refusing transaction,
in its own snapshot. The storage refusal stays authoritative: if the follow-up read fails
or is invalid, the bare refusal is returned. A version or other conflict has no reason
and no blockers.

| Reason       | `blockers`                                                                                                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `active`     | `workspaces`: count of active workspaces; up to 10 by folded name, each with suite and run totals                                                                                                                 |
| `unfinished` | `runs`, `exports`, `uploads`: exact totals and up to 10 rows each, using the same indexed predicates as the busy check (active or charged runs, unsettled or charged exports, staging/publishing/deleting inputs) |
| `not_empty`  | `contents`: direct child folders, suites and inputs; inputs include deleted records, which still hold their folder                                                                                                |

The read is scope-checked (wrong owner `not_found`), runs a fixed number of queries
(no per-row reads), and the reply is validated and capped at 16 KiB.

- One `BEGIN IMMEDIATE` reads the receipt first, then scope (wrong owner is
  `not_found`), expected version and quiescence. Exact replay returns the original
  acknowledgement; changed reuse conflicts; a fresh request for a retired one is `not_found`.
- Migration 026 writes a permanent marker ≤2048 bytes charged against installation
  storage; full capacity refuses atomically. Deleted entity, root and settings IDs,
  including case aliases, can never be reused. No marker expiry or refund.
- Migration 028 adds an irreversible retired flag and moves the private unique name
  key to a reserved value, so a new workspace UUID may reuse the visible name.
- Migration 030 does the same for organisations: `retired`, with the canonical slug
  moved to `retired_slug` and the unique slug key set to `char(1)||id`, so a new
  organisation may reuse the slug. Its settings, receipts and retired workspaces stay;
  SQL rejects new workspaces or settings changes under it. Historical mode still reads it.
- Active or unresolved Run/export work and unfinished input intake refuse retirement;
  already-issued private work keeps its authority, new mutation and unissued Apply do not.
- Workspace- and organisation-scoped HTTP routes check visibility after authorisation,
  before body work (`app/src/adapters/inbound/http/workspace-visibility.ts`), except the
  exact workspace or organisation DELETE, so a replay still gets its original acknowledgement; the historical
  viewer uses its own read-only authority. SQL is the final guard.
- Organisation lists and overviews, counts, recent activity and retention discovery
  exclude a retired organisation or workspace; private delivery, cleanup and settlement reads skip the visibility check.
- Retirement deletes the workspace's `run_pins` rows in its own transaction, before the
  retired flag is set, but frees no bytes itself. Reclamation (`retired-reclaim`, decisions
  034 and 056) then has the backend begin the ordinary deletion intent for every terminal
  Run, pinned and noted ones included (a [set-aside](set-aside.md) Run is skipped and keeps the
  reclamation unfinished), and move every published or failed input to
  `deleting` with a request ID derived from the input, at most 32 rows a turn. Files, ACK
  and settlement follow [retirement](retirement.md); input maintenance removes input bytes.
  Bytes are freed only once removal is proven; receipts, marker, replay floors, tombstones,
  suite and revision rows and each input's metadata charge stay. Multi-attempt,
  export-linked and unfunded Runs, which no release since the floor writes, stay guarded.
- Migration 050 lets an input of a retired workspace reach `deleting` past its revision and
  export pins, and releases the pins of workspaces retired before it.

### Retirement preview

`GET …/workspaces/{workspaceId}/retirement-preview` (`WorkspaceRetirementPreview`) answers,
for a visible workspace, the counts of Runs, pinned Runs, noted Runs, suites, saved
revisions and held inputs, and `reclaimableBytes`: each Run's settled charge less its
2560-byte tombstone, plus held input bytes. One snapshot, a fixed number of indexed
aggregates; a retired or foreign workspace is `not_found`. The web confirmation shows it
before the user retires the workspace.

## Related

- [Retirement](retirement.md), [recovery](recovery.md), [inputs](inputs.md)
- [Decision 020: workspace retirement](../../decisions.md#020-deleting-a-used-workspace-retires-it)
- [Decision 034: retired namespace reclamation](../../decisions.md#034-retired-namespaces-reclaim-through-ordinary-output-deletion)
- [Decision 056: retirement removes everything](../../decisions.md#056-retiring-a-workspace-removes-everything-it-holds)

## Anchors

| Code                                                     | Reviewed       |
| -------------------------------------------------------- | -------------- |
| `app/src/adapters/outbound/sqlite/namespace-deletion/`   | `af4c62d2b7ef` |
| `app/src/adapters/outbound/sqlite/workspace-retirement/` | `a4068bcb7223` |
| `app/src/application/namespace-deletion/blockers.ts`     | `b95ce22ff0a8` |
| `app/src/adapters/inbound/http/workspace-visibility.ts`  | `89d870a75696` |
| `app/src/adapters/outbound/sqlite/retired-reclaim/`      | `e41dae201cd0` |
