# Decision 069: A release case proves copy release under a small pool

Status: accepted on 18 December 2026; built on 18 December 2026 as the report-only
`copy-release` profile (see Consequences for the pool it uses). A follow-up to
[decision 057](057-finalised-copy-release.md); it adds a report-only release case to the
[release](../engineering/release.md) qualification. Behaviour under test:
[copy release](../system/contracts/copy-release.md).

## Context

Copy release frees an agent's staging and output copy once the backend has finalised the run's
output. The release profiles do not prove that freeing matters: `repeated-memory` keeps the stock
128 MiB agent pool, larger than all of its runs' outputs together, so its runs would start whether
or not earlier copies were released. Changing that profile's pool was the open option; it would mix a
second purpose into a memory profile.

## Decision

- **A new release case, not a change to `repeated-memory`.** It gives the agent an output pool that
  holds only two runs' outputs and starts three runs in sequence.
- **Run 3 starts only after copies 1 and 2 are released.** The case passes when run 3 is admitted
  after the backend has released the first two copies, and fails if it is admitted earlier (the pool
  was not small enough to prove anything) or never (release did not free the pool).
- **Report-only first.** It runs on amd64 and arm64 in each release without blocking delivery, and
  becomes required after one release in which it passes on both.
- **`repeated-memory` is unchanged.** Its stock pool and its memory checks stay as they are.

## Rejected

- **Shrink `repeated-memory`'s pool**: couples a memory soak to copy-release timing, so a failure in
  either reads as both.
- **Unit and conformance tests only**: they cover the scanner and replay, not the end-to-end effect on
  admission in a packaged installation.

## Consequences

- The case's profile placement, pool size and timeouts are set when it is built; the release job
  list and its count change with it.
- Copy release is release-proven once the case has passed and is required.
- As built, the pool is one run's 8 MiB output budget, not two. Admission charges a sealed copy only
  its verified bytes plus 2 MiB of late history, so a two-budget pool would admit run 3 with neither
  copy released; with one budget each run, run 3 included, waits for every earlier copy. The case
  recomputes each copy's unreleased charge from the Journal and fails if any would have fit beside
  its successor ([copy-release qualification](../../tools/qualification/native-application/copy-release/CONTEXT.md)).
