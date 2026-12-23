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
/** The deepest failures first: with several shapes to choose from, those are the branch the author meant. */
export function configIssues(errors: readonly ErrorObject[]): ConfigIssue[] {
  const found = errors.filter((error) => !SUMMARIES.has(error.keyword)).map(issue);
  const depth = (value: ConfigIssue) => value.path.split('/').length;
  const unique = new Map(found.map((value) => [`${value.path} ${value.code}`, value]));
  return [...unique.values()].sort((a, b) => depth(b) - depth(a)).slice(0, MAXIMUM_ISSUES);
}
