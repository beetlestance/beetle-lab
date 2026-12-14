# Decision 050: A retry is a new Run with the same inputs

Status: accepted on 14 December 2026. It settles the open question of the run retry plan
(`docs/plans/proposed/run-retry.md` at `cf80741d`, deleted when retry shipped) left by
[decision 047](047-capacity-event-stream-and-run-retry.md), and retires that plan.
Behaviour: [run retry](../system/contracts/run-retry.md).

## Decision

Retrying a Run creates a new Run from the original Run's immutable inputs: the same suite
revision, profile, budget, policy and settings snapshot. The new Run records which Run it
retries (`retryOf`); the original Run is never changed. There are no in-place retries: a Run has
one attempt, terminal Runs never reopen, and every invariant written for one attempt stays.

A retry is always an explicit user action; nothing retries automatically. It is admitted like
`createRun`: the same upgrade fence, storage stall and capacity refusals, and the same receipt
and `requestId` replay rules.

## Why

An in-place retry changes data that is already recorded: the Run's state, outcome, active
attempt, history summary, outputs and their custody. The plan listed the owners that would all
have to change together, with migrations and a runner contract change. A new Run gives the user
the same action, "run this again with the same inputs", with none of that risk, and the two Runs
stay comparable side by side.

## Alternatives

- New attempt under the same Run (the proposed plan): rejected. It reopens terminal Runs and
  rewrites recorded facts.
- Client-side re-submission of the original request: rejected. The client does not hold the
  settings snapshot or the pinned revision, so it could not guarantee the same inputs.
