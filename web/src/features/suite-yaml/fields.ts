import { k6ConfigReference } from '@beetle/contracts/engine-config/k6';
import { isObj } from '../suite-editor/model.js';
import type { Obj, Problem } from '../suite-editor/model.js';

/**
 * Field names and text fields of a configuration, read from the engine's own schemas without compiling them. Everything
 * else is the server's to judge: it refuses the save and names the field.
 */
type Schema = Obj;
const byId = new Map(
  (k6ConfigReference.schemas as readonly unknown[]).map((schema) => [(schema as Schema).$id, schema]),
);

function resolve(schema: Schema, base: Schema): { schema: Schema; base: Schema } {
  if (typeof schema.$ref !== 'string') return { schema, base };
  const [id, pointer] = schema.$ref.split('#');
  const root = id ? (byId.get(id) as Schema | undefined) : base;
  if (!root) return { schema: {}, base };
  const found = (pointer ?? '')
    .split('/')
    .filter(Boolean)
    .reduce<unknown>((node, key) => (node as Obj)[key], root);
  return resolve(found as Schema, root);
}
/** `kind` and `executor` say which of several shapes was meant. */
function fits(schema: Schema, value: Obj): boolean {
  const properties = (schema.properties ?? {}) as Record<string, Schema>;
  return ['kind', 'executor'].every((key) => {
    const rule = properties[key];
    if (!rule) return true;
    if ('const' in rule) return rule.const === value[key];
    return !Array.isArray(rule.enum) || rule.enum.includes(value[key]);
  });
}
type Walk = { found: Problem[]; base: Schema };
const pointer = (path: string, key: string | number) =>
  `${path}/${String(key).replace(/~/g, '~0').replace(/\//g, '~1')}`;

function object(walk: Walk, schema: Schema, value: Obj, path: string): void {
  const properties = (schema.properties ?? {}) as Record<string, Schema>;
  const extra = schema.additionalProperties;
  for (const [key, item] of Object.entries(value)) {
    const at = pointer(path, key);
    if (Object.hasOwn(properties, key)) visit(walk, properties[key]!, item, at);
    else if (extra === false) walk.found.push({ path: at, message: `Unknown field "${key}".` });
    else if (isObj(extra)) visit(walk, extra, item, at);
  }
}
function visit(walk: Walk, raw: Schema, value: unknown, path: string): void {
  if (walk.found.length >= 20) return;
  const { schema, base } = resolve(raw, walk.base);
  const inner = { ...walk, base };
  if (Array.isArray(schema.oneOf)) {
    const branch = isObj(value) && (schema.oneOf as Schema[]).find((item) => fits(item, value));
    if (branch) visit(inner, branch, value, path);
  } else if (schema.type === 'string' && typeof value !== 'string') {
    const name = path.split('/').at(-1);
    walk.found.push({ path, message: `"${name}" must be text. Put quotes around the value.` });
  } else if (isObj(value)) object(inner, schema, value, path);
  else if (Array.isArray(value) && isObj(schema.items))
    value.forEach((item, index) => visit(inner, schema.items as Schema, item, pointer(path, index)));
}
export function fieldProblems(config: Obj): Problem[] {
  const found: Problem[] = [];
  const root = byId.get(k6ConfigReference.schemaId) as Schema;
  visit({ found, base: root }, root, config, '');
  return found;
}
