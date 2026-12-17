# Decision 053: The backend watches its own data root and keeps a metadata floor

Status: accepted on 16 December 2026. It amends the `reason` list of
[decision 051](051-capacity-names-the-store.md) and the installation status read of
[resources](../system/contracts/resources.md#installation-status-read). Plan:
resources R1 and R2 (`docs/plans/active/resources.md`, retired; in Git history at `e0b660ac`). Behaviour: [storage](../system/contracts/storage.md#retention-and-space).

## Decision

- **Its own sample.** The backend reads `statfs` of its data root (`<root>/backend`, pinned by handle)
  every 5 s on its own timer, not only beside a valid agent capabilities frame. A sample older than
  15 s, or a failed one, is unknown, never low. Installation status and the upgrade view report backend
  space from it, so it is measured with the agent disabled or down.
- **A fixed 256 MiB metadata floor.** An internal constant, not a setting, kept for the metadata
  database, collection and settlement of admitted work.
- **Two tiers, measured from free space.** The pool's free-space reserve (`pool.freeSpaceReserveBytes`,
  256 MiB by default, from `backend-agent.json`) still gates dispatch, uploads, exports and the agent's
  output guard exactly as before. The backend adds:
  - **reserve tier**, free space at or below reserve plus floor (512 MiB by default): `createRun`,
    `retryRun`, `createExport`, `createRunExport` and `createInput` get the retryable 503
    `capacity_unavailable` before body parsing;
  - **floor tier**, free space at or below the floor (256 MiB): also upload chunk appends,
    `createSuite`, `createSuiteRevision` and `createFolder`.
    Reads, cancellation, deletion, retention apply, sealing, collection, settlement and sign-in stay
    open: they finish work or give space back.
- **Named everywhere a client looks.** Status adds `storageLow: "reserve" | "floor"`; capacity answers
  `reason: "storage_low"`, after `storage_stalled` and before `object_store_unreachable`;
  `/health/ready` is 503 `not_ready` with reason `storage_low`, the upgrade fence still first.
  `/healthz` stays 200: low space is not a fault of the process. The app shows a banner.

## Why

Below the reserve the backend's capacity lease was revoked and runs stayed queued, while capacity said
`accepting: true`. Every refusal shared one 256 MiB reserve, and nothing was kept back for the
metadata database: a full disk turns SQLite writes into `unavailable` and needs a restart to recover
(packaged full-storage case).

**The tiers stack.** The user set the floor at 256 MiB, the same as the default reserve. Measured as
two thresholds of 256 MiB they would collapse into one line, so the reserve tier sits at reserve plus
floor. Between 512 and 256 MiB free nothing new starts, and admitted runs (their output bounded by
the pool's output allowance, 128 MiB by default) and metadata still have the floor's space. At
256 MiB the agent's guard stops active runs (`output_limit`, unchanged) and the backend stops
metadata growth that is not needed to finish. Lowering the existing reserve instead would have
changed agent and dispatch behaviour that releases already qualify.

**The order** follows decision 051's reasoning: a local disk fault comes before a remote one, and a
stall (no progress at all) before low space (progress, but no room).

## Alternatives

- **A floor setting:** rejected for now. It needs a settings migration and a selector step for a
  number nobody can choose well.
- **Two separate 256 MiB thresholds:** rejected; the tiers collapse.
- **Refuse everything or exit on low space:** rejected for the reason decision 042 gives for stalls:
  admitted work could not finish, and deleting is how space comes back.
- **A new error code:** rejected; `capacity_unavailable` is already what an upload meets on a full
  disk, and capacity and status say why.

## Consequences

- New work stops 256 MiB earlier than the dispatch lease alone did.
- Clients that switch exhaustively on capacity `reason` gain a case.
- With PostgreSQL metadata later, the floor guards only local files.

## Review triggers

Revisit if the metadata database grows by more than the floor between two samples, if the floor
needs to be a setting, or if the backend and the agent stop sharing one disk.
