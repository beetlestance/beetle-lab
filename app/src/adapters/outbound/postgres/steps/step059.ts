/** The frozen schema-58 reason list of `runs`, plus `runtime_lost` (decision 075). */
export const runtimeLostSql = `ALTER TABLE runs DROP CONSTRAINT runs_reason_check;
ALTER TABLE runs ADD CONSTRAINT runs_reason_check CHECK(reason IS NULL OR reason IN ('invalid_config','unsupported_capability','budget_unavailable','setup_failed',
 'engine_crash','memory_limit','timeout','clock_integrity','output_limit','cancelled','execution_lost','runtime_lost','artifact_incomplete','cursor_expired','conflicting_digest','invalid_protocol'));`;
