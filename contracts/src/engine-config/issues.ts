import type { ErrorObject } from 'ajv';

/** One thing wrong with a configuration: a JSON pointer into it and a closed category, never a value. */
export interface ConfigIssue {
  readonly path: string;
  readonly code: 'required' | 'type' | 'format' | 'range' | 'unknown_field';
}
const MAXIMUM_ISSUES = 8;
/** Keywords that only say that one of several shapes did not match; the errors inside them say why. */
const SUMMARIES = new Set(['oneOf', 'anyOf', 'allOf', 'if', 'not', '$ref']);
const CODES: Readonly<Record<string, ConfigIssue['code']>> = {
  required: 'required',
  dependentRequired: 'required',
  type: 'type',
  format: 'format',
  pattern: 'format',
  additionalProperties: 'unknown_field',
  unevaluatedProperties: 'unknown_field',
};
/** The public path grammar names plain fields and indexes; anything else (a header name) stops the path there. */
function publicPath(pointer: string, property: unknown): string {
  const segments = pointer.split('/').slice(1);
  if (typeof property === 'string') segments.push(property);
  let path = '';
  for (const segment of segments) {
    if (!/^(?:[A-Za-z][A-Za-z0-9]*|[0-9]{1,6})$/.test(segment) || path.length + segment.length > 200) break;
    path += `/${segment}`;
  }
  return path;
}
function issue(error: ErrorObject): ConfigIssue {
  const params = error.params as Record<string, unknown>;
  const property = params.missingProperty ?? params.additionalProperty ?? params.unevaluatedProperty;
  return { path: publicPath(error.instancePath, property), code: CODES[error.keyword] ?? 'range' };
}
type Rule = { const?: unknown; enum?: readonly unknown[] } | undefined;
/** Whether the error comes from a shape the value says it is not: its `executor` or `kind` names another one. */
function otherShape(error: ErrorObject): boolean {
  const schema = error.parentSchema as { properties?: Record<string, Rule> } | undefined;
  const data = error.data as Record<string, unknown> | undefined;
  return ['executor', 'kind'].some((key) => {
    const rule = schema?.properties?.[key];
    const named = data?.[key];
    if (named === undefined || rule === undefined) return false;
    if (rule.const !== undefined) return rule.const !== named;
    return rule.enum !== undefined && !rule.enum.includes(named);
  });
}
/**
 * With several shapes to choose from, every branch reports why it did not match. The failures that got deepest
 * into the value are the branch the author meant, and a `const` there only says which branches were others.
 */
export function configIssues(errors: readonly ErrorObject[]): ConfigIssue[] {
  const failed = errors.filter((error) => !SUMMARIES.has(error.keyword));
  const own = failed.filter((error) => !otherShape(error));
  const found = own.length ? own : failed;
  const depth = (error: ErrorObject) => error.instancePath.split('/').length;
  const deepest = Math.max(0, ...found.map(depth));
  const near = found.filter((error) => depth(error) === deepest);
  const telling = near.filter((error) => error.keyword !== 'const');
  const unique = new Map(
    (telling.length ? telling : near).map(issue).map((value) => [`${value.path} ${value.code}`, value]),
  );
  return [...unique.values()].slice(0, MAXIMUM_ISSUES);
}
