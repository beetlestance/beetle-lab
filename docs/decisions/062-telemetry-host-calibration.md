# Decision 062: A host calibration check before the telemetry verdict

Status: accepted on 17 December 2026. It answers the backlog's telemetry comparison noise item with
option 4 of [telemetry noise](../evidence/telemetry-noise-d20e2490.md), using a calibration workload
instead of each mode's spread. Harness: [telemetry profile](../../tools/qualification/native-application/telemetry/CONTEXT.md).

## Decision

- **Calibrate before every trial.** Before each of the ten trials, warm-ups included, the agent
  container runs a fixed CPU-bound workload in a worker thread: an untimed warm-up of 512 rounds,
  then three timed segments of 4096 chained SHA-256 rounds over a fixed 64 KiB block. Each segment
  must end in the same known digest. The trial's calibration is the median segment. It is kept in
  the component report and the public report beside the segment times, the worker's thread CPU time
  and the VM's `/proc/stat` steal ticks over calibration and trial; the last two are reported only.
- **A slowed host withholds the verdict.** When any measured (non-warm-up) trial's calibration is
  more than 10% over the median of the eight measured calibrations, the attempt is `inconclusive`,
  whatever its walls say. Exactly 10% is clean. Warm-up calibrations are recorded and ignored.
- **One repeat, and the first attempt is kept.** An inconclusive attempt is followed by one complete
  new attempt: a fresh installation, output pool, synthetic target and cleanup. A clean repeat's pass
  or target miss decides the job. A second inconclusive attempt fails the job
  (`inconclusive-twice`). Failed attempts (errors, cleanup, invalid evidence) are never repeated.
  The public report keeps every attempt's facts and recomputes the decision from them.
- **The target is unchanged.** On a clean host the attempt is the sum of the four paired on walls over
  the paired off walls, warm-ups excluded, at most 5%, as before. Calibration can only withhold a
  verdict; it cannot turn a clean host's miss into a pass.

## Why

The two false failures (2.2.1 and 2.4.0, both on `ubuntu-24.04-arm`) came from the VM getting less CPU,
not from agent code: the agent's CPU-seconds for the identical 4000 requests rose from the normal
4.1–7.8 to 9.1 and 9.5, off trials slowed as much as on trials in 2.4.0, nothing else ran in the job,
and reruns of the same commit on the same runner image passed. A spread check on walls would also
flag a real regression that shows up only some of the time; calibration measures the host directly,
independently of the agent under test, so a regression that slows on trials on a steady host keeps a
clean calibration and still fails.

SHA-256 chaining is native code with no I/O and almost no allocation; its working set fits a core's
cache, so it measures the CPU time the VM is given rather than memory or disk. The digest proves the
same work ran every time. The median of three segments absorbs one brief interruption, so only a
slowdown that covers most of the calibration moves it. In the agent image under the profile's
limits (1 CPU, read-only, 64 PIDs) on an arm64 development host, ten calibrations measured 96.9–102.6
ms each (within 3% of their median); on hosted runners it is expected to take a few hundred
milliseconds per trial.

## Alternatives

- **Each mode's wall spread above 10%:** rejected; it reads the walls under test, so an intermittent
  regression could be repeated until it passes.
- **Median or trimmed mean of the four pairs, or more pairs:** rejected; they would not have passed
  either failure (+10.9% and +6.3%) or need more trials and larger harness budgets.
- **Repeat inside the same installation:** rejected; twenty trials would retain 160 MiB of output in
  the 128 MiB pool and do 80 000 requests against the 45 000 work bound.
- **Repeat until clean:** rejected; inconclusive twice is not a pass.

## Consequences

- A clean job takes about 6 s longer (ten calibrations). An inconclusive one runs a second complete
  attempt, about 3.5 minutes more.
- The check runner's bound for the comparison rises from 600 s to 1500 s (two 600 s attempts and one
  240 s cleanup between them, plus 60 s), the independent cleanup step from 4 to 8 minutes (one
  cleanup per attempt) and the job from 25 to 40 minutes. These are time bounds, not gates; each
  attempt keeps its own 600 s bound and every per-attempt budget is unchanged.
- The public report becomes version 2: `decision` (verdicts and outcome) and `attempts`, each with its
  own facts, in place of a single `facts`.
- A slowdown shorter than one calibration, between two calibrations, is not detected; the trials it
  touches are judged as before.

## Amendment, 18 December 2026

In the 3.0.0 qualification (run 50115989847) all four attempts met the target (−0.4% to +2.2%)
yet each had one or two trials whose calibration ran 90–120% over the median, so the job failed
`inconclusive-twice`. A slow trial now sets aside only its off/on pair. On a host with a slow trial,
three or more clean pairs that meet the 5% target pass; fewer clean pairs, or a miss, stay
inconclusive, so a miss is only declared on a host with no slow trial (2.4.0's first attempt, a
uniform slowdown that flagged one trial, stays inconclusive). The target is unchanged.
