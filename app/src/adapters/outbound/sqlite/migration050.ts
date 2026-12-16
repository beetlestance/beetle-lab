/**
 * Decision 056: retiring a workspace removes everything it holds. Inputs of a retired workspace
 * may now enter `deleting` even while a saved revision or a finished export still names them
 * (nothing in a retired workspace can run or read them again). Pins of workspaces retired
 * before this schema are released once, as retirement itself now releases them. Frozen copies of
 * the 044 input trigger and the 015 export guard, each with only the retired-workspace exception.
 */
const retired = `EXISTS(SELECT 1 FROM workspaces w WHERE w.organization_id=OLD.organization_id AND w.id=OLD.workspace_id AND w.retired=1)`;
/** The migration 033 predicate, unchanged. */
const retiredPin = (alias: string) =>
  `EXISTS(SELECT 1 FROM workspaces w WHERE w.id=${alias}.workspace_id AND w.organization_id=${alias}.organization_id AND w.retired!=0)`;
export const migration050 = `
DROP TRIGGER inputs_identity;
CREATE TRIGGER inputs_identity BEFORE UPDATE ON input_blobs BEGIN
 SELECT CASE WHEN NEW.id IS NOT OLD.id OR NEW.organization_id IS NOT OLD.organization_id
 OR NEW.workspace_id IS NOT OLD.workspace_id OR NEW.folder_id IS NOT OLD.folder_id
 OR (NEW.name IS NOT OLD.name AND NOT (OLD.state='published' AND NEW.state='published'))
 OR NEW.sha256 IS NOT OLD.sha256 OR NEW.bytes IS NOT OLD.bytes OR NEW.create_request_id IS NOT OLD.create_request_id
 OR (OLD.seal_request_id IS NOT NULL AND NEW.seal_request_id IS NOT OLD.seal_request_id)
 OR (OLD.delete_request_id IS NOT NULL AND NEW.delete_request_id IS NOT OLD.delete_request_id)
 THEN RAISE(ABORT,'immutable input') END;
 SELECT CASE WHEN NEW.version!=OLD.version+1 THEN RAISE(ABORT,'input version') END;
 SELECT CASE WHEN NOT (
 (OLD.state='staging' AND NEW.state='staging' AND NEW.offset>OLD.offset AND NEW.seal_request_id IS OLD.seal_request_id AND NEW.delete_request_id IS OLD.delete_request_id) OR
 (OLD.state='staging' AND NEW.state='publishing' AND NEW.offset=OLD.offset AND NEW.offset=NEW.bytes AND OLD.seal_request_id IS NULL AND NEW.seal_request_id IS NOT NULL AND NEW.delete_request_id IS OLD.delete_request_id) OR
 (OLD.state='publishing' AND NEW.state='published' AND NEW.offset=OLD.offset AND NEW.seal_request_id IS OLD.seal_request_id AND NEW.delete_request_id IS OLD.delete_request_id) OR
 (OLD.state='published' AND NEW.state='published' AND NEW.offset=OLD.offset AND NEW.reason IS OLD.reason AND NEW.published_at IS OLD.published_at AND NEW.seal_request_id IS OLD.seal_request_id AND NEW.delete_request_id IS OLD.delete_request_id) OR
 (OLD.state IN ('staging','publishing','published','failed') AND NEW.state='deleting' AND NEW.offset=OLD.offset AND OLD.delete_request_id IS NULL AND NEW.delete_request_id IS NOT NULL AND NEW.seal_request_id IS OLD.seal_request_id) OR
 (OLD.state='deleting' AND NEW.state IN ('deleting','deleted') AND NEW.offset=OLD.offset AND NEW.seal_request_id IS OLD.seal_request_id AND NEW.delete_request_id IS OLD.delete_request_id) OR
 (OLD.state IN ('staging','publishing','published') AND NEW.state='failed' AND NEW.offset=OLD.offset AND NEW.seal_request_id IS OLD.seal_request_id AND NEW.delete_request_id IS OLD.delete_request_id))
 THEN RAISE(ABORT,'input transition') END;
 SELECT CASE WHEN NEW.state='deleting' AND NOT ${retired} AND EXISTS(SELECT 1 FROM revision_input_pins
 WHERE organization_id=OLD.organization_id AND workspace_id=OLD.workspace_id AND input_id=OLD.id)
 THEN RAISE(ABORT,'retained pin') END; END;
DROP TRIGGER export_input_retained;
CREATE TRIGGER export_input_retained BEFORE UPDATE OF state ON input_blobs WHEN NEW.state!='published' AND NOT ${retired}
 AND EXISTS(SELECT 1 FROM export_input_pins WHERE organization_id=OLD.organization_id AND workspace_id=OLD.workspace_id AND input_id=OLD.id)
 BEGIN SELECT RAISE(ABORT,'export input producer retained');END;
DROP TRIGGER run_pin_delete;
DELETE FROM run_pins WHERE ${retiredPin('run_pins')};
CREATE TRIGGER run_pin_delete BEFORE DELETE ON run_pins WHEN retention_metadata_active()=1 OR ${retiredPin('OLD')}
 BEGIN SELECT RAISE(ABORT,'retained run pin');END;
PRAGMA user_version=50;
`;
