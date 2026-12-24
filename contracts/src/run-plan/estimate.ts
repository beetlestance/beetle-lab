import type { PlanNeeds } from './needs.js';

const MiB = 1_048_576;

/**
 * Measured on 24 December 2026, local Docker (10 CPUs, a busy desktop), k6 2.4.0, a target that answers at once
 * over plain HTTP, 40 s of load per case; recorded in docs/system/contracts/resources.md. Each errs high.
 */
export const PLAN_COSTS = Object.freeze({
  /** 0.33 to 0.6 ms of k6 CPU a request with few requests, 1.5 ms with 30; decision 066 measured 1.4 ms. */
  cpuMillisPerRequest: 1.4,
  cpuBaseMillis: 200,
  /** 119 MiB for one virtual user, then 0.9 to 1.0 MiB each up to 1,000, and about 2.7 MiB a suite request. */
  memoryBaseBytes: 128 * MiB,
  memoryPerVuBytes: 1.2 * MiB,
  memoryPerRequestBytes: 3 * MiB,
  /** 71 MiB more for a 1.9 MiB file; decision: 32 MiB of datasets run in 512 MiB, so larger files cost less a byte. */
  memoryPerInputByte: 12,
  /** One second of chart history: 5 KB for one request, 29 KB for 7 with 2 checks, 101 KB for 30 with 1. */
  windowBaseBytes: 3000,
  windowBytesPerRequest: 3500,
  windowBytesPerAssertion: 700,
  /**
   * A chosen margin, not a measurement: a real service wrote under half the local figure, so a start is refused
   * only when a quarter of the estimate of the fixed-length part cannot fit.
   */
  certainShare: 0.25,
  /** Staging, compiling and collection took under 2 s; the first figure is reserved, the second certain. */
  overheadMs: 10_000,
  leastOverheadMs: 2000,
});

/** The most chart history the engine keeps of a run with a sampled target (engines/k6/wrapper/attempt/reservation.ts). */
export const HISTORY_LIMIT_BYTES = 30 * MiB;
/** Shares the engine takes before history (engines/k6/wrapper/attempt/reservation.ts). */
const OUTPUT_FIXED_BYTES = 5 * MiB;
const TARGET_BYTES = 2 * MiB;
/** What the compiled script may take, the engine's prepare limit; history has the rest, a quarter at least. */
const SCRIPT_BYTES = 4 * MiB;

/** The chart history a run with this output limit keeps, its recordings not counted. */
export function historyShareBytes(outputBytes: number, targetSampled: boolean): number {
  const control = Math.max(65_536, Math.floor(outputBytes / 32));
  const live = Math.min(8 * MiB, Math.floor(outputBytes / 8));
  // The numeric MiB, the result, one staging MiB and the reports; a sampled target keeps two more.
  const others = 2 * MiB + 65_536 + 524_288 + (targetSampled ? TARGET_BYTES : 0);
  const left = outputBytes - control - live - others;
  const share = Math.max(Math.floor(left / 4), left - SCRIPT_BYTES);
  // A run without a sampled target has one MiB more of its execute phase for history.
  return Math.max(0, Math.min(HISTORY_LIMIT_BYTES + (targetSampled ? 0 : MiB), share));
}

export interface PlanEstimate {
  readonly cpuMillis: number | null;
  readonly memoryBytes: number;
  readonly historyBytes: number;
  readonly outputBytes: number;
  /** The same for the part that cannot end early. */
  readonly leastHistoryBytes: number;
  readonly leastOutputBytes: number;
  readonly timeoutMs: number;
  /** The least time the run takes, so a longer plan than this cannot finish within it. */
  readonly leastMs: number;
  /** The longest the load itself can take; beyond the allowed time it may be cut short. */
  readonly longestMs: number;
}

export function estimatePlan(plan: PlanNeeds, targetSampled: boolean): PlanEstimate {
  const window =
    PLAN_COSTS.windowBaseBytes +
    plan.requests * PLAN_COSTS.windowBytesPerRequest +
    plan.assertions * PLAN_COSTS.windowBytesPerAssertion;
  const history = (ms: number, bytes = window) => (Math.ceil(ms / 1000) + 5) * bytes;
  // History has what the script leaves after the fixed shares, the live view's eighth and control's 1/32. No
  // output limit keeps more history than the engine's, so a plan past it needs no more than that.
  const fixed = OUTPUT_FIXED_BYTES + (targetSampled ? TARGET_BYTES : 0);
  const output = (bytes: number) => {
    const kept = Math.min(bytes, HISTORY_LIMIT_BYTES);
    const left = Math.min(4 * kept, kept + SCRIPT_BYTES);
    return Math.ceil((left + fixed) / (1 - 1 / 8 - 1 / 32) / MiB) * MiB;
  };
  const rate = plan.peakRequestsPerSecond;
  // A second holds no series for a request that was not sent in it, so a slow plan writes less.
  const sent = rate === null ? 1 : Math.min(1, rate / Math.max(1, plan.requests));
  const least =
    history(plan.certainMs, PLAN_COSTS.windowBaseBytes + (window - PLAN_COSTS.windowBaseBytes) * sent) *
    PLAN_COSTS.certainShare;
  return {
    cpuMillis: rate === null ? null : Math.ceil(PLAN_COSTS.cpuBaseMillis + rate * PLAN_COSTS.cpuMillisPerRequest),
    memoryBytes: Math.ceil(
      PLAN_COSTS.memoryBaseBytes +
        plan.vus * PLAN_COSTS.memoryPerVuBytes +
        plan.requests * PLAN_COSTS.memoryPerRequestBytes +
        plan.inputBytes * PLAN_COSTS.memoryPerInputByte,
    ),
    historyBytes: history(plan.boundMs),
    outputBytes: output(history(plan.boundMs)),
    leastHistoryBytes: least,
    leastOutputBytes: output(least),
    timeoutMs: plan.boundMs + plan.aroundMs + PLAN_COSTS.overheadMs,
    leastMs: plan.certainMs + PLAN_COSTS.leastOverheadMs,
    longestMs: plan.boundMs + PLAN_COSTS.leastOverheadMs,
  };
}
