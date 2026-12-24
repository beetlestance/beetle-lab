import { createHash } from 'node:crypto';
import { createConfigSchema } from '@beetle/contracts/engine-config';
import { k6ConfigReference } from '@beetle/contracts/engine-config/k6';

/**
 * The k6 schema for a suite whose values are not all known: wherever it asks for a text, a number, a yes or no, a
 * fixed word or a file, a `${NAME}` still to be filled is accepted too. Everything else stands: unknown and missing
 * fields, list sizes, and the identifiers, which values never fill.
 */
const pending = (maximum: number) => ({ type: 'string', maxLength: maximum, pattern: '\\$\\{\\}' });
/** Room over a field's own length for the shortened `${}` of each variable in it. */
const VARIABLES = 96;
/** A file's place holds a variable, or the name it was filled with while the file is still to be uploaded. */
const FILE = { type: 'string', maxLength: 4096 };
const SCALARS: readonly unknown[] = ['string', 'number', 'integer', 'boolean'];
/** Fields typed as identifiers that values do fill, unlike `id`, `scenarioId` and `requestId`. */
const FILLED_IDENTIFIERS: readonly string[] = ['name', 'column'];
function orVariable(schema: Record<string, unknown>): unknown {
  if (!String(schema.$ref).endsWith('/identifier')) return relaxed(schema);
  return { anyOf: [schema, pending(64 + VARIABLES)] };
}

const relaxedEach = (schemas: object): object =>
  Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, relaxed(schema, name)]));

/** The subschemas under one keyword, relaxed in turn. */
function child([key, value]: [string, unknown]): [string, unknown] {
  if (key === 'properties' || key === '$defs') return [key, relaxedEach(value as object)];
  if (['items', 'additionalProperties', 'anyOf'].includes(key)) return [key, relaxed(value)];
  // A choice told apart by a word that is still a variable can fit more than one branch.
  return key === 'oneOf' ? ['anyOf', relaxed(value)] : [key, value];
}
/** A schema of one value, rather than of an object or a list, also accepts a variable. */
function orPending(source: Record<string, unknown>, copy: object): object {
  if (!SCALARS.includes(source.type) && !('const' in source) && !('enum' in source)) return copy;
  const length = typeof source.maxLength === 'number' ? source.maxLength : 256;
  return { anyOf: [copy, pending(length + VARIABLES)] };
}
function relaxed(schema: unknown, name = ''): unknown {
  if (Array.isArray(schema)) return schema.map((item) => relaxed(item));
  if (schema === null || typeof schema !== 'object') return schema;
  if (name === 'identifier') return schema;
  if (FILLED_IDENTIFIERS.includes(name)) return orVariable(schema as Record<string, unknown>);
  if (name === 'input') return { anyOf: [schema, FILE] };
  const source = schema as Record<string, unknown>;
  return orPending(source, Object.fromEntries(Object.entries(source).map(child)));
}

/** A variable's name does not count towards a field's length. */
function shortened(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(/\$\{[^{}]*\}/g, '${}');
  if (Array.isArray(value)) return value.map(shortened);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shortened(item)]));
}

const schema = createConfigSchema({
  schemas: k6ConfigReference.schemas.map((schema) => relaxed(schema)),
  schemaId: k6ConfigReference.schemaId,
  digest: (value) => createHash('sha256').update(value).digest('hex'),
});
export const k6DraftSchema = {
  validate: (config: unknown): boolean => schema.validate(shortened(config)),
  issues: (config: unknown) => schema.issues(shortened(config)),
};
