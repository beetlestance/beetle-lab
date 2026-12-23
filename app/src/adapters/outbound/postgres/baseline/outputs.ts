import { byteLength, globMatch, jsonArrayLength, jsonNumber, jsonText, jsonType, jsonValid } from '../dialect.js';
import { boundedUniqueJson, jsonElements, jsonMembers, jsonSame } from '../dialect-json.js';
import { row } from './common.js';
import { purgedOriginal } from './originals.js';

/**
 * Domain (c), output custody: the result or manifest payload and the artifact slots of an attempt
 * whose output allocation P4b's domain (b) holds. The FKs to execution_records are in `crossDomainSql` (`after-b.ts`);
 * the slots' FK to execution_output_sources is added by `closures.ts`, which creates that table.
 *
 * `beetle_json_keys_unique` is SQLite's `json_tree … GROUP BY parent,key HAVING count(*)>1` probe
 * (see `boundedUniqueJson`), written as a recursive query so deep documents need no plpgsql stack.
 * It takes text and parses it only after `pg_input_is_valid`: a guarded `CASE … ELSE x::json`
 * would still raise, because the planner folds the cast when plpgsql binds NEW's values.
 */
const uniqueKeys = `
CREATE FUNCTION beetle_json_keys_unique(doc text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT AS $$
 DECLARE root json; BEGIN
 IF NOT pg_input_is_valid(doc,'json') THEN RETURN false; END IF;
 root := doc::json;
 RETURN NOT EXISTS(WITH RECURSIVE node(value) AS (SELECT root UNION ALL
  SELECT child.value FROM node, LATERAL (
   SELECT e.value FROM json_each(CASE json_typeof(node.value) WHEN 'object' THEN node.value ELSE '{}'::json END) e
   UNION ALL SELECT a.value FROM json_array_elements(CASE json_typeof(node.value) WHEN 'array' THEN node.value ELSE '[]'::json END) a(value)
  ) child WHERE json_typeof(child.value) IN ('object','array'))
 SELECT 1 FROM node WHERE json_typeof(value)='object' AND (SELECT count(*)<>count(DISTINCT key) FROM json_each(value)));
 END $$;
`;

const tables = `
CREATE TABLE execution_output_payloads (
 attempt_id text PRIMARY KEY, kind text NOT NULL CHECK(kind IN ('result','manifest')),
 canonical_json text NOT NULL CHECK(${jsonValid('canonical_json')}
  AND ${byteLength('canonical_json')} BETWEEN 1 AND CASE kind WHEN 'result' THEN 65536 ELSE 73728 END));
CREATE VIEW execution_output_charges AS SELECT attempt_id, ${byteLength('canonical_json')} AS body_bytes,
 CASE kind WHEN 'manifest' THEN coalesce((SELECT sum(${jsonNumber('elements.value', '$.bytes')})
  FROM ${jsonElements('canonical_json', '$.result.artifacts')}),0) ELSE 0 END AS artifact_bytes
 FROM execution_output_payloads;
CREATE TABLE execution_output_slots (
 attempt_id text NOT NULL, ordinal bigint NOT NULL CHECK(ordinal BETWEEN 0 AND 127),
 slot_json text NOT NULL, PRIMARY KEY(attempt_id,ordinal));
CREATE UNIQUE INDEX output_slot_token ON execution_output_slots(attempt_id,${jsonText('slot_json', '$.t')});
`;

/** The payload's own scope: the document for a result, `$.result` for a manifest. */
const scope =
  "(CASE NEW.kind WHEN 'result' THEN (NEW.canonical_json)::json ELSE (NEW.canonical_json)::json->'result' END)";
const doc = 'NEW.canonical_json';
const artifactBytes = `(CASE NEW.kind WHEN 'manifest' THEN coalesce((SELECT sum(${jsonNumber('value', '$.bytes')}) FROM ${jsonElements(doc, '$.result.artifacts')}),0) ELSE 0 END)`;
const is = (a: string, b: string) => `${a} IS NOT DISTINCT FROM ${b}`;
const binding = ['organizationId', 'workspaceId', 'attemptId', 'intentDigest', 'journalAuthority'];
const bindingColumns = ['organization_id', 'workspace_id', 'attempt_id', 'intent_digest', 'journal_authority'];

/** The four checks output_payload_insert and output_payload_update share, after their own. */
const payloadChecks = `
 IF NOT EXISTS(SELECT 1 FROM execution_records e JOIN attempt_output_allocations a ON a.attempt_id=e.attempt_id
  WHERE e.attempt_id=NEW.attempt_id AND e.journal_authority IS NOT NULL
  AND ${is(jsonText(scope, '$.organizationId'), 'e.organization_id')} AND ${is(jsonText(scope, '$.workspaceId'), 'e.workspace_id')}
  AND ${is(jsonText(scope, '$.attemptId'), 'e.attempt_id')}
  AND ${is(jsonType(scope, '$.generation'), "'integer'")} AND ${is(jsonNumber(scope, '$.generation'), '1')}
  AND (NEW.kind='result' OR (e.acknowledged_generation IS NOT DISTINCT FROM 1
  AND ${binding.map((name, i) => is(jsonText(doc, `$.binding.${name}`), `e.${bindingColumns[i]}`)).join(' AND ')}
  AND ${is(jsonType(doc, '$.version'), "'integer'")} AND ${is(jsonNumber(doc, '$.version'), '1')}
  AND ${is(jsonType(doc, '$.binding.generation'), "'integer'")} AND ${is(jsonNumber(doc, '$.binding.generation'), '1')})))
 THEN PERFORM beetle_abort('payload requires original identity'); END IF;
 IF NEW.kind='manifest' AND (${jsonType(doc, '$.result.artifacts')} IS DISTINCT FROM 'array'
  OR ${jsonArrayLength(doc, '$.result.artifacts')}>128 OR EXISTS(SELECT 1 FROM ${jsonElements(doc, '$.result.artifacts')}
  WHERE ${jsonType('value', '$.bytes')} IS DISTINCT FROM 'integer' OR ${jsonNumber('value', '$.bytes')} NOT BETWEEN 0 AND 9007199254740991))
 THEN PERFORM beetle_abort('unsafe artifact charge'); END IF;
 IF NOT EXISTS(SELECT 1 FROM attempt_output_allocations a WHERE a.attempt_id=NEW.attempt_id
  AND ${byteLength(doc)}<=a.maximum_payload_bytes AND ${artifactBytes}<=a.maximum_payload_bytes-${byteLength(doc)}
  AND coalesce((SELECT retained_bytes FROM event_cursors WHERE attempt_id=NEW.attempt_id),0)
  <=a.maximum_payload_bytes-${byteLength(doc)}-${artifactBytes})
 THEN PERFORM beetle_abort('payload allowance exceeded'); END IF;`;

const payloadBounded = `
 IF NOT ${boundedUniqueJson(doc, "CASE NEW.kind WHEN 'result' THEN 65536 WHEN 'manifest' THEN 73728 ELSE 0 END")}
 THEN PERFORM beetle_abort('invalid bounded unique output JSON'); END IF;`;

const payloadFunctions = `
CREATE FUNCTION absence_execution_output_payloads() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM execution_output_absence_finalizations WHERE attempt_id=NEW.attempt_id)
  OR (NEW.kind='manifest' AND EXISTS(SELECT 1 FROM execution_output_absences WHERE attempt_id=NEW.attempt_id))
 THEN PERFORM beetle_abort('closed absence custody'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION finalized_custody() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM execution_output_finalizations WHERE attempt_id=NEW.attempt_id)
 THEN PERFORM beetle_abort('finalized output custody'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION output_payload_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN${payloadBounded}
 IF EXISTS(SELECT 1 FROM execution_output_payloads WHERE attempt_id=NEW.attempt_id)
 THEN PERFORM beetle_abort('retained output payload'); END IF;${payloadChecks}
 RETURN NEW; END $$;
CREATE FUNCTION output_payload_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN${payloadBounded}
 IF NEW.attempt_id IS DISTINCT FROM OLD.attempt_id OR NOT ((NEW.kind IS NOT DISTINCT FROM OLD.kind
  AND NEW.canonical_json IS NOT DISTINCT FROM OLD.canonical_json) OR (OLD.kind='result' AND NEW.kind='manifest'
  AND ${jsonText(doc, '$.result')} IS NOT DISTINCT FROM OLD.canonical_json))
 THEN PERFORM beetle_abort('immutable output payload'); END IF;${payloadChecks}
 RETURN NEW; END $$;
`;

/** An agent token, as SQLite's lower-case UUID test spells it. */
function token(e: string): string {
  const dashes = [9, 14, 19, 24].map((at) => `substr(${e},${at},1)='-'`).join(' AND ');
  return `(length(${e})=36 AND ${e}=lower(${e}) AND ${dashes} AND length(replace(${e},'-',''))=32 AND ${globMatch(`replace(${e},'-','')`, '*[^0-9a-f]*', true)})`;
}
const hex64 = (e: string) => `(length(${e})=64 AND ${globMatch(e, '*[^0-9a-f]*', true)})`;
const s = (path: string) => jsonText('NEW.slot_json', `$.${path}`);
const o = (path: string) => jsonText('OLD.slot_json', `$.${path}`);
const n = (path: string) => jsonNumber('NEW.slot_json', `$.${path}`);
const t = (path: string) => jsonType('NEW.slot_json', `$.${path}`);
const same = (path: string) => jsonSame('NEW.slot_json', `$.${path}`, 'OLD.slot_json', `$.${path}`);
/** SQLite `json_extract(p.canonical_json,'$.result.artifacts['||NEW.ordinal||'].bytes')`. */
const artifact = "(p.canonical_json)::json #> ARRAY['result','artifacts',NEW.ordinal::text]";
const manifestBytes = `(SELECT ${jsonNumber(artifact, '$.bytes')} FROM execution_output_payloads p WHERE p.attempt_id=NEW.attempt_id AND p.kind='manifest')`;

/** A slot has its six members; an update also allows `f`, once a copy of it was damaged (schema 71). */
const slotShape = (members: string, keys: string) => `
 IF NOT ${boundedUniqueJson('NEW.slot_json', '256')} THEN PERFORM beetle_abort('invalid output slot'); END IF;
 IF ${jsonType('NEW.slot_json', '$')} IS DISTINCT FROM 'object' OR (SELECT count(*) FROM ${jsonMembers('NEW.slot_json')})<>${members}
  OR EXISTS(SELECT 1 FROM ${jsonMembers('NEW.slot_json')} WHERE key NOT IN (${keys}))`;

const slotInsert = `${slotShape('6', "'v','t','o','p','i','w'")}
  OR ${t('v')} IS DISTINCT FROM 'integer' OR ${n('v')} IS DISTINCT FROM 1 OR ${t('o')} IS DISTINCT FROM 'integer' OR ${n('o')} IS DISTINCT FROM 0
  OR ${s('p')} IS DISTINCT FROM 'transferring' OR ${t('i')} IS DISTINCT FROM 'null' OR ${t('w')} IS DISTINCT FROM 'null'
  OR ${t('t')} IS DISTINCT FROM 'text' OR NOT ${token(s('t'))}
  OR EXISTS(SELECT 1 FROM execution_output_slots WHERE attempt_id=NEW.attempt_id AND ordinal=NEW.ordinal)
  OR NOT EXISTS(SELECT 1 FROM execution_output_payloads p WHERE p.attempt_id=NEW.attempt_id AND p.kind='manifest'
  AND NEW.ordinal<${jsonArrayLength('p.canonical_json', '$.result.artifacts')})
 THEN PERFORM beetle_abort('closed initial output slot'); END IF;`;

const slotUpdateShape = `${slotShape(`6+(${jsonType('NEW.slot_json', '$.f')} IS NOT NULL)::int`, "'v','t','o','p','i','w','f'")}
  OR ${t('v')} IS DISTINCT FROM 'integer' OR ${n('v')} NOT BETWEEN 1 AND 9007199254740991
  OR ${t('o')} IS DISTINCT FROM 'integer' OR ${n('o')} NOT BETWEEN 0 AND 9007199254740991
  OR ${t('t')} IS DISTINCT FROM 'text' OR NOT ${token(s('t'))}
  OR ${t('p')} IS DISTINCT FROM 'text' OR ${s('p')} NOT IN ('transferring','publishing','published','damaged')
  OR (${t('f')} IS NOT NULL AND (${t('f')} IS DISTINCT FROM 'integer' OR ${n('f')} NOT BETWEEN 1 AND 3))
  OR NOT (${t('i')}='null' OR (${t('i')}='text' AND ${hex64(s('i'))}))
  OR NOT (${t('w')}='null' OR (${t('w')}='text' AND ${token(s('w'))}))
 THEN PERFORM beetle_abort('closed output slot'); END IF;`;

const counted = jsonNumber('OLD.slot_json', '$.f');
/** Back to the first byte, counting one damaged copy; the third ends the slot (SQLite migration 071). */
const damage =
  `(${o('p')} IN ('transferring','publishing') AND ${o('w')} IS NOT NULL AND ${s('w')} IS NULL AND ${s('i')} IS NULL` +
  ` AND ${n('o')}=0 AND ${n('f')} IS NOT DISTINCT FROM coalesce(${counted},0)+1` +
  ` AND ${s('p')}=CASE WHEN ${n('f')}<3 THEN 'transferring' ELSE 'damaged' END)`;
/** The five moves of output_slot_update: claim, transfer, publish, published and damage. */
const slotMoves = [
  ...[
    `${o('p')}='transferring' AND ${same('p')} AND ${o('w')} IS NULL AND ${s('w')} IS NOT NULL AND ${same('i')} AND ${same('o')}`,
    `${o('p')}='transferring' AND ${same('p')} AND ${o('w')} IS NOT NULL AND ${same('w')} AND (${t('i')}='text' AND ${hex64(s('i'))})` +
      ` AND (${o('i')} IS NULL OR ${same('i')}) AND (NOT ${same('i')} OR NOT ${same('o')})`,
    `${o('p')}='transferring' AND ${s('p')}='publishing' AND ${o('w')} IS NOT NULL AND ${same('w')} AND ${same('i')} AND ${same('o')}`,
    `${o('p')}='publishing' AND ${s('p')}='published' AND ${o('w')} IS NOT NULL AND ${s('w')} IS NULL AND ${same('o')}`,
  ].map((move) => `(${move} AND ${n('f')} IS NOT DISTINCT FROM ${counted})`),
  damage,
].join('\n  OR ');

const slotTransition = `
 IF NEW.attempt_id IS DISTINCT FROM OLD.attempt_id OR NEW.ordinal IS DISTINCT FROM OLD.ordinal OR NOT ${same('t')}
  OR ${jsonNumber('OLD.slot_json', '$.v')}>=9007199254740991 OR ${n('v')} IS DISTINCT FROM ${jsonNumber('OLD.slot_json', '$.v')}+1
  OR (${n('o')}<${jsonNumber('OLD.slot_json', '$.o')} AND NOT ${damage}) OR ${n('o')}>${manifestBytes}
  OR (${s('i')} IS NULL AND ${n('o')}<>0)
  OR (${s('p')} IN ('publishing','published') AND (${s('i')} IS NULL OR ${n('o')} IS DISTINCT FROM ${manifestBytes}))
  OR NOT (${slotMoves})
 THEN PERFORM beetle_abort('illegal output slot transition'); END IF;`;

export const slotUpdateFunction = `CREATE FUNCTION output_slot_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN${slotUpdateShape}${slotTransition}
 RETURN NEW; END $$;`;

const slotFunctions = `
CREATE FUNCTION absence_custody() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM execution_output_absences WHERE attempt_id=NEW.attempt_id)
 THEN PERFORM beetle_abort('closed absence custody'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION output_slot_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN${slotInsert}
 RETURN NEW; END $$;
${slotUpdateFunction}
`;

const PAYLOADS = 'execution_output_payloads';
const SLOTS = 'execution_output_slots';

const triggers =
  row('absence_execution_output_payloads_insert', 'BEFORE INSERT', PAYLOADS, 'absence_execution_output_payloads') +
  row('absence_execution_output_payloads_update', 'BEFORE UPDATE', PAYLOADS, 'absence_execution_output_payloads') +
  row('finalized_payload_update', 'BEFORE UPDATE', PAYLOADS, 'finalized_custody') +
  row('output_payload_insert', 'BEFORE INSERT', PAYLOADS, 'output_payload_insert') +
  purgedOriginal(PAYLOADS, 'output_payload_retained') +
  row('output_payload_update', 'BEFORE UPDATE', PAYLOADS, 'output_payload_update') +
  row('absence_execution_output_slots_insert', 'BEFORE INSERT', SLOTS, 'absence_custody') +
  row('absence_execution_output_slots_update', 'BEFORE UPDATE', SLOTS, 'absence_custody') +
  row('finalized_slot_insert', 'BEFORE INSERT', SLOTS, 'finalized_custody') +
  row('finalized_slot_update', 'BEFORE UPDATE', SLOTS, 'finalized_custody') +
  row('output_slot_insert', 'BEFORE INSERT', SLOTS, 'output_slot_insert') +
  purgedOriginal(SLOTS, 'output_slot_retained') +
  row('output_slot_update', 'BEFORE UPDATE', SLOTS, 'output_slot_update');

export const outputsSql = uniqueKeys + tables + payloadFunctions + slotFunctions + triggers;
