import { safeRelativePath } from './address.js';
import { problem } from './types.js';
import type { Config, RunProblem } from './types.js';

const VARIABLE = /\{\{env\.([^{}]*)\}\}/g;
type Request = {
  id: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body?: { kind: string; value?: unknown };
};

/** Replaces `{{env.name}}`; a name the environment does not define stays and becomes a problem. */
function filler(variables: ReadonlyMap<string, string>, problems: RunProblem[]) {
  const text = (value: string, field: string): string =>
    value.replace(VARIABLE, (whole, name: string) => {
      const found = variables.get(name);
      if (found !== undefined) return found;
      problems.push(problem('variable_unknown', field, `No variable ${name} in this environment (used in ${field})`));
      return whole;
    });
  const path = (value: string, field: string): string => {
    const filled = text(value, field);
    if (filled !== value && !filled.includes('{{') && !safeRelativePath(filled))
      problems.push(problem('config_invalid', field, `${field} is not a usable path once its variables are filled in`));
    return filled;
  };
  const json = (value: unknown, field: string): unknown => {
    if (typeof value === 'string') return text(value, field);
    if (Array.isArray(value)) return value.map((item) => json(item, field));
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, json(item, field)]));
  };
  const fields = (values: Record<string, string>, field: string): Record<string, string> =>
    Object.fromEntries(Object.entries(values).map(([key, value]) => [key, text(value, `${field}/${key}`)]));
  return { text, path, json, fields };
}

/** Paths, query and header values, JSON body text and the probe paths. Input files are never rewritten. */
export function substituteVariables(
  config: Config,
  variables: ReadonlyMap<string, string>,
): { config: Config; problems: RunProblem[] } {
  const problems: RunProblem[] = [];
  const fill = filler(variables, problems);
  const requests = (config.requests as Request[]).map((request) => {
    const at = `/requests/${request.id}`;
    const body = request.body;
    return {
      ...request,
      path: fill.path(request.path, `${at}/path`),
      query: fill.fields(request.query, `${at}/query`),
      headers: fill.fields(request.headers, `${at}/headers`),
      ...(body?.kind === 'json' ? { body: { ...body, value: fill.json(body.value, `${at}/body`) } } : {}),
    };
  });
  const result: Config = { ...config, requests };
  for (const key of ['readiness', 'targetSampling'] as const) {
    const probe = config[key] as { path: string } | undefined;
    if (probe) result[key] = { ...probe, path: fill.path(probe.path, `/${key}/path`) };
  }
  const recordings = config.recordings as Record<string, string> | undefined;
  if (recordings)
    result.recordings = Object.fromEntries(
      Object.entries(recordings).map(([key, value]) => [
        key,
        key.endsWith('Path') ? fill.path(value, `/recordings/${key}`) : value,
      ]),
    );
  return { config: result, problems };
}
