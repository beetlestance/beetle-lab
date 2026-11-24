/**
 * Input rename: a published input may change only its display name, with version+1
 * (an unchanged name is an accepted rename too, like other namespace renames).
 * Every other identity column, request ID, offset, reason and timestamp stays fixed;
 * the name stays immutable in every other transition. Bytes, digests and revision
 * pins are untouched. Frozen copy of the migration 003 trigger plus this one transition.
 */
export const migration045 = `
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
 SELECT CASE WHEN NEW.state='deleting' AND EXISTS(SELECT 1 FROM revision_input_pins
 WHERE organization_id=OLD.organization_id AND workspace_id=OLD.workspace_id AND input_id=OLD.id)
 THEN RAISE(ABORT,'retained pin') END; END;
PRAGMA user_version=45;
`;
