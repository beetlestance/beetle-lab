const MiB = 1_048_576;
/**
 * The most a run is allowed: 35 minutes, which fits a 30-minute load with its readiness, graceful stop and cooldown,
 * and the output that keeps its chart history. The engine follows these two figures of the run itself, so nothing
 * else repeats them.
 */
export const LONG_RUN = Object.freeze({ timeoutMs: 2_100_000, runOutputBytes: 160 * MiB });
/** What a run that names no time gets, and the engine's limit for preparing one, which no length changes. */
export const DEFAULT_RUN_TIMEOUT_MS = 300_000;
