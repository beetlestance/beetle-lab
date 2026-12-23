import type { DatabaseSync } from 'node:sqlite';
import { boundedUniqueJson } from './output-payloads/index.js';

/**
 * A copied output file that does not match its checksum is copied again a bounded number of times, then stays
 * `damaged` and unpublished (decision 086). A slot counts its damaged copies in `f` and may move back to its first
 * byte only by counting one. A run with a damaged file finalizes `errored` / `artifact_incomplete`, and deleting it
 * accepts the damaged slot. Metadata migration 071; the limit of 3 is `OUTPUT_COPY_LIMIT` as this schema holds it.
 */
const value = (field: string, row = 'NEW') => `json_extract(${row}.slot_json,'$.${field}')`;
const type = (field: string) => `json_type(NEW.slot_json,'$.${field}')`;
const uuid = (field: string) => `(length(${value(field)})=36 AND ${value(field)}=lower(${value(field)})
 AND substr(${value(field)},9,1)='-' AND substr(${value(field)},14,1)='-'
 AND substr(${value(field)},19,1)='-' AND substr(${value(field)},24,1)='-'
 AND length(replace(${value(field)},'-',''))=32 AND replace(${value(field)},'-','') NOT GLOB '*[^0-9a-f]*')`;
const same = (field: string) => `${value(field)} IS ${value(field, 'OLD')}`;
const old = (field: string) => value(field, 'OLD');
const size = `(SELECT json_extract(p.canonical_json,'$.result.artifacts['||NEW.ordinal||'].bytes')
 FROM execution_output_payloads p WHERE p.attempt_id=NEW.attempt_id AND p.kind='manifest')`;
const identity = `(${type('i')}='text' AND length(${value('i')})=64 AND ${value('i')} NOT GLOB '*[^0-9a-f]*')`;
const owned = `${old('w')} IS NOT NULL AND ${same('w')}`;
const claim = `(${old('p')}='transferring' AND ${same('p')} AND ${old('w')} IS NULL
 AND ${value('w')} IS NOT NULL AND ${same('i')} AND ${same('o')} AND ${same('f')})`;
const progress = `(${old('p')}='transferring' AND ${same('p')} AND ${owned}
 AND ${identity} AND (${old('i')} IS NULL OR ${same('i')})
 AND (${value('i')} IS NOT ${old('i')} OR ${value('o')} IS NOT ${old('o')}) AND ${same('f')})`;
const begin = `(${old('p')}='transferring' AND ${value('p')}='publishing'
 AND ${owned} AND ${same('i')} AND ${same('o')} AND ${same('f')})`;
const publish = `(${old('p')}='publishing' AND ${value('p')}='published'
 AND ${old('w')} IS NOT NULL AND ${value('w')} IS NULL AND ${same('o')} AND ${same('f')})`;
const damage = `(${old('p')} IN ('transferring','publishing') AND ${old('w')} IS NOT NULL AND ${value('w')} IS NULL
 AND ${value('i')} IS NULL AND ${value('o')}=0 AND ${value('f')} IS coalesce(${old('f')},0)+1
 AND ${value('p')}=CASE WHEN ${value('f')}<3 THEN 'transferring' ELSE 'damaged' END)`;
const slotUpdate = `
CREATE TRIGGER output_slot_update BEFORE UPDATE ON execution_output_slots BEGIN
 SELECT CASE WHEN ${boundedUniqueJson('outputSlot')} IS NOT 1 THEN RAISE(ABORT,'invalid output slot') END;
 SELECT CASE WHEN json_type(NEW.slot_json) IS NOT 'object'
 OR (SELECT count(*) FROM json_each(NEW.slot_json))!=6+(${type('f')} IS NOT NULL)
 OR EXISTS(SELECT 1 FROM json_each(NEW.slot_json) WHERE key NOT IN ('v','t','o','p','i','w','f'))
 OR ${type('v')} IS NOT 'integer' OR ${value('v')} NOT BETWEEN 1 AND 9007199254740991
 OR ${type('o')} IS NOT 'integer' OR ${value('o')} NOT BETWEEN 0 AND 9007199254740991
 OR ${type('t')} IS NOT 'text' OR NOT ${uuid('t')}
 OR ${type('p')} IS NOT 'text' OR ${value('p')} NOT IN ('transferring','publishing','published','damaged')
 OR (${type('f')} IS NOT NULL AND (${type('f')} IS NOT 'integer' OR ${value('f')} NOT BETWEEN 1 AND 3))
 OR NOT (${type('i')}='null' OR ${identity})
 OR NOT (${type('w')}='null' OR (${type('w')}='text' AND ${uuid('w')}))
 THEN RAISE(ABORT,'closed output slot') END;
 SELECT CASE WHEN NEW.attempt_id IS NOT OLD.attempt_id OR NEW.ordinal IS NOT OLD.ordinal OR NOT ${same('t')}
 OR ${old('v')}>=9007199254740991 OR ${value('v')} IS NOT ${old('v')}+1
 OR (${value('o')}<${old('o')} AND NOT ${damage}) OR ${value('o')}>${size}
 OR (${value('i')} IS NULL AND ${value('o')}!=0)
 OR (${value('p')} IN ('publishing','published') AND (${value('i')} IS NULL OR ${value('o')} IS NOT ${size}))
 OR NOT (${claim} OR ${progress} OR ${begin} OR ${publish} OR ${damage})
 THEN RAISE(ABORT,'illegal output slot transition') END;
END;`;

type Edit = readonly [prior: string, next: string];
const damaged = `EXISTS(SELECT 1 FROM execution_output_slots d WHERE d.attempt_id=e.attempt_id
 AND json_extract(d.slot_json,'$.p')='damaged')`;
const finalization: readonly Edit[] = [
  // A damaged slot is settled custody: it is never published.
  [
    'x.attempt_id=e.attempt_id AND (',
    `x.attempt_id=e.attempt_id AND json_extract(x.slot_json,'$.p') IS NOT 'damaged' AND (`,
  ],
  [
    "THEN 'finished' ELSE NULL END state",
    `THEN CASE WHEN ${damaged} THEN 'errored' ELSE 'finished' END ELSE NULL END state`,
  ],
  [
    'CASE WHEN r.cancellation_requested=0 AND coalesce(',
    `CASE WHEN NOT ${damaged} AND r.cancellation_requested=0 AND coalesce(`,
  ],
  ['ELSE NULL END reason', `WHEN ${damaged} THEN 'artifact_incomplete' ELSE NULL END reason`],
];
const deletionFile: readonly Edit[] = [
  [
    `json_extract(s.slot_json,'$.p')='published'
 AND json_extract(s.slot_json,'$.i') IS NOT NULL`,
    `(json_extract(s.slot_json,'$.p')='damaged'
 OR json_extract(s.slot_json,'$.p')='published' AND json_extract(s.slot_json,'$.i') IS NOT NULL)`,
  ],
];

/** Replaces one view or trigger by its stored SQL with each edit applied exactly once. */
function rewrite(db: DatabaseSync, type: 'view' | 'trigger', name: string, edits: readonly Edit[]): void {
  let sql = db.prepare('SELECT sql FROM sqlite_schema WHERE type=? AND name=?').get(type, name)?.sql;
  if (typeof sql !== 'string') throw new Error(`Missing ${type} ${name}`);
  for (const [prior, next] of edits) {
    if (sql.split(prior).length !== 2) throw new Error(`Unexpected predecessor of ${name}`);
    sql = sql.replace(prior, () => next);
  }
  db.exec(`DROP ${type} ${name};\n${sql};`);
}

/** Caller owns the exclusive transaction. */
export function migrate071(db: DatabaseSync): void {
  db.exec(`DROP TRIGGER output_slot_update;${slotUpdate}`);
  rewrite(db, 'view', 'output_finalization_evidence', finalization);
  rewrite(db, 'trigger', 'output_deletion_file_insert', deletionFile);
  db.exec('PRAGMA user_version=71;');
}
