# Decision 056: Retiring a workspace removes everything it holds

Status: accepted on 16 December 2026. It amends [decision 034](034-retired-namespace-reclamation.md)
and [decision 020](020-workspace-retirement.md). Behaviour: [namespaces](../system/contracts/namespaces.md#deletion-and-workspace-retirement)
and [storage](../system/contracts/storage.md#retention-and-space).

## Decision

- **Everything goes.** After retirement the reclaim sweep offers every terminal Run of the
  workspace, pinned and noted ones included, and every published or failed input, revision-pinned
  ones included. Suites and saved revisions carry no storage charge; their rows stay as history
  metadata behind the retired flag.
- **Pins are released by retirement itself.** The retirement transaction deletes the workspace's
  `run_pins` rows before it sets the retired flag, so migration 033's `run_pin_delete` guard still
  holds unchanged, and a refused retirement rolls the release back. Migration 050 releases the pins
  of workspaces retired before this release.
- **Notes need nothing new.** Migration 047 already lets settlement purge a Run's note and its
  search postings; the sweep simply stops skipping noted Runs.
- **Inputs use their own deletion path.** The sweep moves a retired workspace's `published` or
  `failed` input to `deleting` with a request ID derived from the input, so a replay begins the
  same deletion. Input maintenance then removes the bytes and refunds them. Migration 050 lets
  that move past the revision-pin and export-pin guards only when the workspace is retired. The
  65,536-byte metadata charge of each input stays, like the namespace marker.
- **The confirmation is the request.** The web retirement dialog reads
  `GET …/workspaces/{workspaceId}/retirement-preview` (Runs, pinned and noted Runs, suites,
  revisions, inputs, bytes to be freed) and says plainly that pinned and noted Runs are removed.
  The receipted `DELETE` of the workspace is the explicit request; there is no separate release
  API.
- Everything else in decision 034 stands: ordinary intents, at most 32 a turn shared by inputs
  and Runs, deterministic IDs, bytes freed only once cleanup is proven, tombstones, receipts,
  marker and replay floors kept.

## Why

Retiring a workspace is the deliberate act of discarding it. A pin or note protects a Run from
retention inside a live workspace; once the workspace is gone nobody can read, unpin or use that
Run, so keeping its bytes only strands storage. Showing the counts before confirmation keeps the
choice informed without a second flow. Multi-attempt, export-linked and legacy Runs are not
produced by any release since the 2.0.2 floor, so the sweep keeps its guards for them and no
longer lists them as classes.

## Alternatives

- Keep pins forever (decision 034): rejected, it strands up to 256 Runs per workspace.
- An installation-scope pin-release API with a list route: rejected as more surface for the same
  outcome; the retirement confirmation already carries the intent and a receipt.
- Delete suite and revision rows: rejected, they hold no bytes and back history foreign keys.

## Consequences

Migration 050 (metadata schema 50) replaces `inputs_identity` and `export_input_retained` and
releases old retired pins; its test starts at the schema 47 floor. Retirement is not reversible
and now also removes pinned work, which the dialog states. An export job's own standalone output
in a retired workspace stays with the Exports backlog row.

## Review triggers

Revisit if a user needs a retired workspace's pinned Run back, or if suite and revision metadata
of retired workspaces becomes a material share of the database.
