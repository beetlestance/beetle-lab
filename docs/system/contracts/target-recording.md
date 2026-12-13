# Active target recording

Owner: `engines/k6/wrapper/attempt/target.ts`, composing the target sampler and
`engines/k6/wrapper/target-archive`. This records samples and carries their optional prefix in approved live frames.
Native/public active history returns captured target samples and the browser
merges them on entry/reconnect. Each live frame still carries at most eight.

## Limits and authority

| Rule             | Value                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------- |
| Enabled          | target sampling configured and trusted live-mailbox opt-in enabled                                                  |
| Reservation      | 1 MiB carved from the accepted output budget before history/build; execute also reserves that MiB                   |
| File             | fixed `target-samples.ndjson`, exclusive no-follow create, owned 0600 regular single-link file and pinned 0700 root |
| Header           | version 1, scope, artifact UUID, approved interval                                                                  |
| Records          | one JSON sample per line, contiguous sequence 1..256; at most 16 KiB per line and 1 MiB overall                     |
| Native work      | one append original; writes at most 64 KiB with bounded partial-write calls; no queue or per-sample sync            |
| Completed prefix | immutable scope, interval, count, file UUID, byte extent and SHA-256 through the last complete newline              |

Prefixes describe completed advisory bytes, not crash durability, adopted output
or sealed evidence. Partial and failed bytes remain charged. An in-flight append
retains its previous prefix; failure, fencing or close withdraws it. Fixed-file
custody is shared with the metric archive through `AppendFiles`.

## Composition and phase accounting

Sampling takes the original baseline before native execution. Before the measured
transition, samples stay in the sampler's existing bounded memory. After execute
starts, recording writes a header and that retained snapshot. Any not-yet-retained
observation waits for this same initialization original, then appends serially;
there is no duplicate sample, second corpus or queue. With no measured marker,
no archive is created. All archive bytes are charged to execute, including the
baseline snapshot and cooldown observations.

Cooldown and recording drain before collect. The sealed `target-runtime.json`
keeps its existing format, reservation, publication gate and retained samples.
The active archive is never named in the sealed artifact manifest. Recording
failure blocks execution/publication and preserves its original fixed cause
across execution callbacks; a failed close blocks sealing. Shutdown first drains
the sampler and archive initialization, then closes the archive's retained file.

`targetSampling.units` optionally declares compatible units for each fixed metric.
Config and sealed report reference one shared schema. Sampling freezes a detached
declaration before baseline; its bytes remain inside the same 1 MiB report cap.
Active samples stay raw; the verified pinned revision supplies their unit context.
Only declared units convert for presentation. Older reports stay explicitly raw;
missing units never imply bytes, percent or milliseconds. Incompatible dimensions
are rejected; non-finite converted values stay unknown. No outcome changes.
Live chart groups normalize fully declared readings to MB, %, ms and counts.
A known series without units keeps its whole group raw with explicit source labels;
missing series do not block conversion. Positive underflow stays unknown, never zero.
Hover outside observed coverage or across a marked gap stays unknown.

## Prefix transport

`LiveMetricArchivePrefix.target` optionally carries the target archive's scope,
UUID, interval, count, fixed path, completed extent and hash. The schema fixes
256 samples and 1 MiB; its scope matches the enclosing frame and all three file
UUIDs differ. The target interval must match the approved source even if current
target readings are unavailable. The publisher drops an invalid/unaffordable target
hint before dropping the metric prefix; frame size, cadence and budgets stay exact.
The agent independently checks the approved interval. Its private frozen baseline
refuses UUID/interval/count/extent/hash regression and survives omitted hints;
equal counts keep exact bytes/hash, increasing counts require growing bytes.
Returned frame mutation cannot change this baseline. Metadata hints grant no
sealed-result authority. Target-file reads additionally require the existing
approved actor, native custody and [active-history verification](active-history.md).
The stopped-run checkpoint writer may include the same approved target prefix.
It syncs the captured extent before committing the slot and drains before the
target archive closes.

## GC pause evidence

A sampler response may declare `gc.pauseWindow` with a positive integer
`generation`, a nonnegative collection sequence `through`, and up to 16
completed pause durations in `recentMs`, oldest first, ending at `through`.
The reporter changes generation when its collection sequence resets. Values
are explicitly milliseconds. Optional malformed evidence is omitted during
sampling. Sealed reports and recorded history retain valid samples under the
existing reservation. The phase maximum uses only intervals between observed
endpoints in one generation. A later window can bridge a missing observation
if it still covers every pause. Incomplete events, contradictory overlap or
a reset leave the value unknown. A lifetime maximum is never substituted.

## Managed request landmarks

A complete native k6 execution can seal optional request landmarks in the
target report. The wrapper takes the earliest execute dispatch counter and
latest HTTP duration point, whose native timestamp records completion. Only
approved request labels participate, and per-label dispatch and completion counts
must agree with ordered extrema. The bounded tracker consumes the existing
metric stream. It emits no extra metric records and keeps no request log.
The report exposes UTC landmarks separately from sampler phases, whose labels
remain as recorded. Old, incomplete and unmatched sources omit the field.
The numeric archive keeps its existing format. No execution outcome changes.

## Anchors

| Code                                                   | Reviewed       |
| ------------------------------------------------------ | -------------- |
| `engines/k6/wrapper/attempt/attempt.ts`                | `5169cbe63842` |
| `engines/k6/wrapper/attempt/target.ts`                 | `fd78520678d8` |
| `engines/k6/wrapper/attempt/reservation.ts`            | `12f541325e84` |
| `engines/k6/wrapper/target-sampling/`                  | `6afe70750068` |
| `engines/k6/wrapper/target-archive/`                   | `f3ed71774788` |
| `contracts/runner/v1/target-runtime-units.schema.json` | `05a6a5565ff1` |
| `contracts/src/target-runtime/`                        | `cc1c391100f1` |
| `engines/k6/wrapper/artifact-custody/append-files.ts`  | `1f2f174f427d` |
| `contracts/api/v2/live-history-prefix.schema.json`     | `995b549a49d8` |
| `contracts/api/v2/live-metrics.schema.json`            | `4a5bca53993c` |
| `contracts/src/api/live-metrics.ts`                    | `ccdcac92e02b` |
| `agent/src/live-metrics/`                              | `7fb297c9699c` |
| `engines/k6/wrapper/live/`                             | `3a169b475efb` |
| `web/src/features/runs/live/target-charts.ts`          | `788710258b75` |
| `web/src/features/runs/live/Charts.tsx`                | `73a0db730fd4` |
