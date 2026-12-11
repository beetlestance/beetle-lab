/**
 * Who asked for an export's cancellation: `user` through the cancel API, or `system` when the agent
 * reported a cancellation the backend had not requested (its own stop: deadline, output limit,
 * artifact or clock integrity, shutdown). Older cancelled rows stay null; no source is invented.
 * The ready index serves the bounded newest-ready-script read by acceptance order.
 */
export const migration043 = `
ALTER TABLE export_jobs ADD COLUMN cancelled_by TEXT
 CHECK(cancelled_by IS NULL OR (cancelled_by IN ('user','system') AND cancellation_requested=1));
CREATE TRIGGER exports_cancelled_by BEFORE UPDATE ON export_jobs BEGIN
 SELECT CASE WHEN (OLD.cancelled_by IS NOT NULL AND NEW.cancelled_by IS NOT OLD.cancelled_by)
 OR (OLD.cancellation_requested=1 AND OLD.cancelled_by IS NULL AND NEW.cancelled_by IS NOT NULL)
 OR (OLD.cancellation_requested=0 AND NEW.cancellation_requested=1 AND NEW.cancelled_by IS NULL)
 THEN RAISE(ABORT,'invalid export cancellation source') END;
END;
CREATE INDEX exports_revision_ready ON export_jobs(organization_id,workspace_id,revision_id,queue_order DESC)
 WHERE state='ready';
PRAGMA user_version=43;
`;
