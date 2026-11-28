# Decision 039: Released runtimes are removed from Journal facts

Status: accepted on 27 November 2026. Amends the runtime retirement rules of
[decision 018](018-docker-host-trust-boundary.md) and the
[retirement contract](../system/contracts/retirement.md#retired-runtime-association).

## Decision

A released attempt's engine container and live mailbox volume are named and
authorised by Journal facts alone, so neither depends on the installed catalog.

- **Identity.** The stored reservation's `runtimeId` and `specDigest`, the attempt
  key, the intent digest and the installation ID give the runtime name
  (`runtimeName`) and the seven exact `dev.beetle.*` labels. Labels the image adds
  are ignored; any other `dev.beetle.*` difference refuses.
- **Removal.** Only the stopped original with that ID and those labels is deleted,
  with `force=false&v=false`; ID and name absence are then confirmed and a same-name
  replacement refuses. The mailbox volume `<name>-live` is deleted with
  `force=false` only when its labels match exactly; Docker refuses a volume in use.
  A missing container or volume counts as absent. The daemon is qualified first.
- **Retirement.** Runtime retirement keeps the exact plan path while the catalog
  still resolves the offer. When an upgrade replaced the engine (`CatalogError`, or
  `InstallationError('catalog')`) it uses the retained identity instead. The
  installation drain then only asserts that no Supervisor actor remains.
- **Reaper.** Each running agent sweeps its installation every 60 seconds, at most
  16 attempts within 30 seconds. Docker labels only nominate an attempt. It is
  removed only when the Journal shows admission released and settled with the same
  intent digest, delivery or absence closure (delivery close reads the stopped
  mailbox), a released reservation with runtime and spec, no Supervisor actor, and
  the shared cleanup lease is free. Output files stay for retirement.

## Why

An upgrade that re-pinned an engine made every earlier attempt unresolvable:
`catalog.resolve` refused the stored offer, retirement returned `execution_lost`,
and the backend retried forever, so those Runs could never be deleted. Separately,
finished attempts kept a stopped container and a tmpfs volume until their Run was
deleted, which most Runs never are.

## Limits

The mailbox volume no longer needs the persisted runtime association on these paths.
Its authority is the released reservation, the exact labels and Docker's in-use
refusal. A crash between container and volume deletion leaves an orphan volume that
the next sweep removes. Charged, running, never-started and foreign runtimes are
never touched; other installations' resources are outside the label filter.

## Alternatives

- Keep every engine ever installed in the catalog: rejected. It grows without bound
  and keeps unsupported images resolvable.
- Delete containers by label alone: rejected. Labels are not authority; a Journal
  fact must name the exact runtime ID.
- Remove containers when the attempt finishes: rejected. Delivery may still read the
  stopped mailbox, so removal waits for closure.

## Review triggers

Revisit if containers are reused across attempts, if the reservation stops recording
`runtimeId` or `specDigest`, or if a second agent may share an installation.
