const MiB = 1_048_576;
/**
 * What a run of up to 30 minutes is allowed: its time, and the output that keeps its chart history. The engine
 * follows these two figures of the run itself, so nothing else repeats them.
 */
export const LONG_RUN = Object.freeze({ timeoutMs: 1_800_000, runOutputBytes: 160 * MiB });
/** What a run that names no time gets, and the engine's limit for preparing one, which no length changes. */
export const DEFAULT_RUN_TIMEOUT_MS = 300_000;
