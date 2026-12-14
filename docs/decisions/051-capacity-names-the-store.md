# Decision 051: Capacity names an unreachable artefact store

Status: accepted on 14 December 2026. It amends the `reason` list of
[decision 047](047-capacity-event-stream-and-run-retry.md) and closes the capacity gap left by
[decision 044](044-bring-your-own-store.md).
Behaviour: [public API](../system/contracts/public-api.md#capacity) and
[external stores](../system/contracts/external-stores.md#failure-modes).

## Decision

- **A fourth reason.** `GET /api/v2/capacity` answers `reason` `object_store_unreachable`, with
  `accepting` false, while the bound external artefact store does not answer. The order is now
  `upgrade_pending`, `storage_stalled`, `object_store_unreachable`, `agent_unavailable`; null
  when none applies.
- **One source.** It is projected from the same `getInstallationStatus` read as the rest of
  capacity: the reason holds exactly while that read's `storeStatus.artefacts` is
  `unreachable`. A local installation has no `storeStatus` and never answers it.
- **Nothing else changes.** The refusal a new run meets stays the retryable 503
  `storage_unavailable`; `/healthz` and `/health/ready` already name the stall. Capacity still
  carries no identifier, count, timestamp or measurement; the store's address and `checkedAt`
  stay behind the session in `storeStatus`.

## Why

Since decision 044, an unreachable store refuses new runs, but capacity answered
`accepting: true` (or named only the agent), so a client saw "accepting" and then a 503. It
takes a session to find out why. The reason is a fixed enum value and says no more than the
public `/health/ready` already does.

**The order** follows admission (`guardAdmission` in `storage-admission.ts`) and
`/health/ready`: the upgrade fence, then a file stall, then the store. So the reason is the
refusal a new run meets first, and an upgrade is never hidden: the host tool's candidate check
expects `upgrade_pending`. A file stall comes before the store, as on `/healthz`: it is on the
backend's own disk, staging for the store goes through it, and it stays a local fault for the
operator to fix first even when the store is down as well. The store comes before the agent: it
refuses new runs at the door, and with an unready agent too it is still the first thing to fix
for new work to be admitted.

## Alternatives

- **Reuse `storage_stalled`**: rejected. It points the operator at the local disk while the
  fault is the bucket or the network to it.
- **Reuse the error code `storage_unavailable`**: rejected. That code also covers busy metadata
  reads, so it would not say which store to look at.
- **The store before the file stall**: rejected. It would disagree with `/healthz` and with the
  refusal a new run meets, and would hide a local fault behind a remote one.

## Consequences

- Clients that switch exhaustively on `reason` gain a case; the generated types say so.
- The web app reads `getInstallationStatus`, not capacity, and is unchanged.

## Review triggers

Revisit if a second external store (metadata, staging) gains its own stall, or if capacity
needs to say which store.
