import { normalizedName, requireRule } from '../namespaces/index.js';
import { parseValues } from './env-text.js';
import { hasLoneSurrogate } from './types.js';
import type { EnvironmentSettings, SecretReference } from './types.js';

export type SettingIssue = { path: string; code: 'format' | 'conflict' };

const references = (secrets: readonly SecretReference[]): SecretReference[] =>
  secrets.map(({ name, provider, locator, version }) => ({
    name,
    provider,
    locator,
    ...(version === undefined ? {} : { version }),
  }));
/**
 * The settings as stored: only the known fields, in a fixed order. What the type fixes cannot be chosen: prod always
 * asks and never takes a personal agent; local never asks and always may.
 */
export function canonicalSettings(input: EnvironmentSettings): EnvironmentSettings {
  const { type } = input;
  const name = normalizedName(input.name);
  requireRule(!hasLoneSurrogate(name));
  return {
    name,
    type,
    agent: input.agent,
    limits: { maxRequestsPerSecond: input.limits.maxRequestsPerSecond, maxDurationMs: input.limits.maxDurationMs },
    adminsOnly: input.adminsOnly,
    confirm: type === 'prod' || (type === 'stage' && input.confirm),
    personalAgents: type === 'local' || (type === 'stage' && input.personalAgents),
    values: input.values,
    secrets: references(input.secrets),
  };
}
/** Rules the schema cannot express: readable values, and each secret name once. */
export function valueIssues(values: string, secrets: readonly SecretReference[] = []): SettingIssue[] {
  const lines = parseValues(values).issues.map(({ line }) => ({ path: `/values/${line}`, code: 'format' as const }));
  const names = secrets.map((secret) => secret.name);
  const repeated = names.flatMap((name, index) =>
    names.indexOf(name) === index ? [] : [{ path: `/secrets/${index}/name`, code: 'conflict' as const }],
  );
  const texts = [
    values,
    ...secrets.flatMap(({ name, provider, locator, version }) => [name, provider, locator, version]),
  ];
  const broken = texts.some((text) => text !== undefined && hasLoneSurrogate(text));
  return [...lines, ...repeated, ...(broken ? [{ path: '/values', code: 'format' as const }] : [])];
}
export const canonicalReferences = references;
