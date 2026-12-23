import { normalizedName } from '../namespaces/index.js';
import { validAddress } from './address.js';
import type { EnvironmentSettings } from './types.js';

export type SettingIssue = { path: string; code: 'format' | 'conflict' };

function repeated(path: string, keys: readonly string[]): SettingIssue[] {
  return keys.flatMap((key, index) =>
    keys.indexOf(key) === index ? [] : [{ path: `${path}/${index}/name`, code: 'conflict' as const }],
  );
}
/** The settings as stored: only the known fields, in a fixed order, with the name normalised. */
export function canonicalSettings(input: EnvironmentSettings): EnvironmentSettings {
  return {
    name: normalizedName(input.name),
    services: input.services.map(({ service, address }) => ({ service, address })),
    variables: input.variables.map(({ name, value }) => ({ name, value })),
    secrets: input.secrets.map(({ name, provider, locator, version }) => ({
      name,
      provider,
      locator,
      ...(version === undefined ? {} : { version }),
    })),
    agentLabel: input.agentLabel,
    limits: { maxRequestsPerSecond: input.limits.maxRequestsPerSecond, maxDurationMs: input.limits.maxDurationMs },
    confirm: input.confirm,
    adminsOnly: input.adminsOnly,
  };
}
/** Rules the schema cannot express: usable addresses, and each name once. */
export function settingsIssues(settings: EnvironmentSettings): SettingIssue[] {
  const addresses = settings.services.flatMap((entry, index) =>
    validAddress(entry.address) ? [] : [{ path: `/services/${index}/address`, code: 'format' as const }],
  );
  return [
    ...addresses,
    ...repeated(
      '/services',
      settings.services.map((entry) => entry.service),
    ),
    ...repeated(
      '/variables',
      settings.variables.map((entry) => entry.name),
    ),
    ...repeated(
      '/secrets',
      settings.secrets.map((entry) => entry.name),
    ),
  ];
}
