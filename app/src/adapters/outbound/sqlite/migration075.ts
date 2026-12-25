/**
 * Decision 096: one suite can be deleted once no run and no script export refers to it. A row of `suite_deletions`,
 * written first in the same transaction, is what lets its revisions, their run counts and their input pins go; for any
 * other suite they stay as fixed as before. Foreign keys still refuse a suite with runs or exports. Metadata
 * migration 075.
 */
const inputOf = (alias: string) =>
  `organization_id=${alias}.organization_id AND workspace_id=${alias}.workspace_id AND input_id=${alias}.input_id`;
const pinsLeft = `SELECT count(*) FROM revision_input_pins WHERE ${inputOf('OLD')}`;
const revisionLeaves = `EXISTS(SELECT 1 FROM suite_revisions r JOIN suite_deletions d ON d.suite_id=r.suite_id WHERE r.id=OLD.revision_id)`;
export const migration075 = `
CREATE TABLE suite_deletions (
 suite_id TEXT PRIMARY KEY CHECK(length(suite_id)=36 AND suite_id=lower(suite_id)),
 organization_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version>=1)) WITHOUT ROWID;
DROP TRIGGER revisions_no_delete;
CREATE TRIGGER revisions_no_delete BEFORE DELETE ON suite_revisions
 WHEN NOT EXISTS(SELECT 1 FROM suite_deletions WHERE suite_id=OLD.suite_id)
 BEGIN SELECT RAISE(ABORT,'immutable revision'); END;
DROP TRIGGER revision_run_count_delete;
CREATE TRIGGER revision_run_count_delete BEFORE DELETE ON suite_revision_run_counts
 WHEN OLD.run_count!=0 OR NOT ${revisionLeaves}
 BEGIN SELECT RAISE(ABORT,'retained revision run count'); END;
DROP TRIGGER pins_no_delete;
CREATE TRIGGER pins_no_delete BEFORE DELETE ON revision_input_pins WHEN NOT ${revisionLeaves}
 BEGIN SELECT RAISE(ABORT,'retained pin'); END;
DROP TRIGGER input_usage_counts_no_delete;
CREATE TRIGGER input_usage_counts_no_delete BEFORE DELETE ON input_usage_counts WHEN (${pinsLeft})!=0
 BEGIN SELECT RAISE(ABORT,'input usage count'); END;
CREATE TRIGGER input_usage_release AFTER DELETE ON revision_input_pins BEGIN
 UPDATE input_usage_counts SET revisions=(${pinsLeft}) WHERE ${inputOf('OLD')} AND (${pinsLeft})>0;
 DELETE FROM input_usage_counts WHERE ${inputOf('OLD')} AND (${pinsLeft})=0;
END;
PRAGMA user_version=75;
`;
