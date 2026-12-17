# Telemetry comparison noise at d20e2490: options for the user

Read on 17 December 2026 from the published `telemetry-public.json` report artifacts of the 2.2.1
release run [49050414330](https://github.com/beetlestance/beetle-lab/actions/runs/49050414330)
(source `87c6046c`) and the 2.4.0 release run
[49927061610](https://github.com/beetlestance/beetle-lab/actions/runs/49927061610) (source `d20e2490`).
Nothing was rerun. This is a proposal only: the gate is unchanged and the choice is the user's.

## What the gate does

`telemetry` (`tools/qualification/native-application/telemetry/compare.ts`) runs ten trials in the
order off, on, off, on, on, off, off, on, on, off. The first two are warm-up; the other eight form four
off/on pairs. It passes when the sum of the four on walls is at most 5% over the sum of the four off
walls.

## Per-pair results

Each cell is the on wall over the off wall of one pair, minus 1. "Spread" is the slowest trial of a mode
over its fastest, minus 1.

| Release, job (artifact)              | Pairs (%)                | Gate (sum) | Median of pairs | Off spread | On spread |
| ------------------------------------ | ------------------------ | ---------- | --------------- | ---------- | --------- |
| 2.2.1 arm64, attempt 1 (16649191921) | +30.2, +21.8, −1.3, −0.1 | **+12.8**  | +10.9           | 2.4%       | 34.0%     |
| 2.2.1 arm64, rerun (16666752422)     | +5.4, +0.9, +1.2, +0.0   | +1.9       | +1.1            | 3.1%       | 4.8%      |
| 2.2.1 amd64 (16649561964)            | +5.8, +1.8, +0.5, +5.5   | +3.4       | +3.6            | 4.2%       | 1.6%      |
| 2.4.0 arm64, attempt 1 (17056684544) | +9.4, +6.7, +5.9, +4.6   | **+6.5**   | +6.3            | 28.8%      | 25.6%     |
| 2.4.0 arm64, rerun (17087377424)     | +5.2, +1.6, +1.1, +4.2   | +3.0       | +2.9            | 3.0%       | 1.1%      |
| 2.4.0 amd64 (17059690457)            | +5.0, +1.2, +2.1, +1.5   | +2.4       | +1.8            | 3.0%       | 2.8%      |

Both failures were on arm64 and passed when only the failed job was rerun on unchanged code. They
failed in different ways:

- **2.2.1**: two slow trials in a row (trials 3 and 4, 16.8 s and 15.5 s against about 12.6 s). The
  off, on, on, off order puts two on trials next to each other, so one burst of about 30 s landed on the
  on side of two pairs.
- **2.4.0**: the whole job ran on a slow host. Off walls ranged from 12.3 s to 15.8 s and every pair was
  4.6–9.4% over. No single pair was an outlier.

## Options

1. **Median of pair ratios (4 pairs).** It would not have passed either failure: +10.9% and +6.3%. With
   four pairs the median is the mean of the middle two, so one outlier pair is absorbed but two are not.
   Passing runs barely change (+1.1% to +3.6%). Cost: none. Gain: small.
2. **Trimmed mean (4 pairs).** Dropping the highest and lowest pair leaves the same middle two, so at
   four pairs it equals option 1. It only differs from the median with six or more pairs.
3. **More pairs, with a median or trimmed mean.** With eight pairs and the median, a two-trial burst
   like 2.2.1's would have touched at most two pairs, and the median would come from the clean ones. It
   does not help a slow host like 2.4.0's, because every pair moves. Cost: 8 more trials, about 105 s
   more per architecture, plus startup time. Constraints in the harness: each trial keeps 8 MiB of
   output in the 128 MiB pool without purge (18 trials need 144 MiB), and its work bound of 45 000
   requests would become 72 000. Both are harness changes as well as a gate change.
4. **A validity check before the verdict (not asked for, listed for completeness).** If either mode's
   spread is above about 10%, report the job as inconclusive and repeat it once, instead of failing it.
   Both failures were flagged (34.0%, and 28.8%/25.6%), and no passing job came close (4.8% at most). A
   real regression moves every on trial alike, so it keeps a low spread and still fails. Cost: a repeat
   only on noisy hosts. Risk: a regression that only shows up some of the time could be repeated until
   it passes. Capping it at one repeat, and reporting the first result, limits that.

Changing the order to strict alternation (off, on, off, on, …) would split a burst between both modes.
It would also lose the off, on, on, off order's cancellation of a steady drift, so it is not proposed
alone.

## Suggested decision

Option 1 or 2 on its own gives almost nothing at four pairs. If one failure per few releases is too
many, options 3 and 4 together cover both kinds of failure seen so far: more pairs with a median
absorb a burst, and the spread check catches a slow host. Option 4 alone is the cheaper change and
would have caught both failures.
