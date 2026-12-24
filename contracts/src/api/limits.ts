import { EXPORT_CONTROL_BYTES, EXPORT_RESULT_BYTES } from '../export-job/values.js';

/** Full 1 MiB config plus scoped revision/receipt envelope; runner bounds stay separate. */
export const API_MAXIMUM_JSON_BYTES = 2_097_152;
export const SUITE_MAXIMUM_CONFIG_BYTES = 1_048_576;
/** JSON values in a saved configuration. A run and an export wrap it in more, within the codec's 65,536. */
export const SUITE_MAXIMUM_CONFIG_VALUES = 64_000;

/** The largest script an export may be asked for, within an output budget that also covers its own records. */
export const exportScriptBytes = (outputBytes: number): number =>
  Math.min(67_108_864, outputBytes - EXPORT_CONTROL_BYTES - EXPORT_RESULT_BYTES);

/** Largest published script a revision script read returns inline; larger ones are downloaded. */
export const REVISION_SCRIPT_INLINE_BYTES = 1_048_576;

/** Complete run-event JSON page, including metadata and cursors. */
export const RUN_EVENT_PAGE_BYTES = 262_144;

/** Public artifact metadata page; native file records retain their 4 KiB bound. */
export const RUN_ARTIFACT_PAGE_BYTES = 73_728;

/** Complete retained-metric catalogue/sample JSON page. */
export const RUN_METRIC_PAGE_BYTES = 262_144;

/** Full bounded four-run comparison; no configurations or artifact bytes. */
export const RUN_COMPARISON_BYTES = 262_144;
