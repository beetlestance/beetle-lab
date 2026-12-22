/** One stored frame is at most a live frame (64 KiB) plus its envelope. */
export const LIVE_HISTORY_FRAME_MESSAGE_BYTES = 65_536 + 2048;
export const LIVE_HISTORY_LIST_BYTES = 32_768;
/** Rows kept per attempt; the thinning stride doubles when any bound is passed. */
export const LIVE_HISTORY_MAX_WINDOWS = 600;
/**
 * The reply is at most 2 MiB and 65 536 JSON nodes; the header, subset and prefix take under 2 000 of them,
 * so the series of every kept window share what is left.
 */
export const LIVE_HISTORY_MAX_NODES = 60_000;
export const LIVE_HISTORY_MAX_BYTES = 1_500_000;
export const LIVE_HISTORY_ATTEMPTS = 32;
/** The recorder keeps a point at least this far from the last one, doubled each time a bound is passed. */
export const LIVE_HISTORY_MIN_STRIDE_MS = 2000;
