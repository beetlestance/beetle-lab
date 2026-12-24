import { parseValues } from './env-text.js';
import type { ConfigRequest, ConfigScenario } from './select.js';
import { hasLoneSurrogate } from './types.js';
import type { Config, Pin, SuiteEnvironments, SuiteFile } from './types.js';

export type PartIssue = { path: string; code: 'format' | 'conflict' };
type Only = NonNullable<SuiteEnvironments['only']>;
type Limited = NonNullable<Only['requests']>;

const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
const requestIds = (config: Config) => new Set(list<ConfigRequest>(config.requests).map((item) => item?.id));
function scenarioIds(config: Config) {
  const plan = config.loadPlan as { scenarios?: unknown } | undefined;
  return new Set(list<ConfigScenario>(plan?.scenarios).map((item) => item?.id));
}
function environmentIssues(part: SuiteEnvironments): PartIssue[] {
  const ids = part.environments.map((entry) => entry.environmentId.toLowerCase());
  return part.environments.flatMap((entry, index) => {
    const at = `/environments/environments/${index}`;
    const repeated =
      ids.indexOf(ids[index]!) === index ? [] : [{ path: `${at}/environmentId`, code: 'conflict' as const }];
    const lines = parseValues(entry.values).issues.map(({ line }) => ({
      path: `${at}/values/${line}`,
      code: 'format' as const,
    }));
    const broken = hasLoneSurrogate(entry.values) ? [{ path: `${at}/values`, code: 'format' as const }] : [];
    return [...repeated, ...lines, ...broken];
  });
}
/** Every environment `only` names must be one the suite supports, and every id one the configuration has. */
function onlyIssues(config: Config, part: SuiteEnvironments): PartIssue[] {
  const supported = new Set(part.environments.map((entry) => entry.environmentId.toLowerCase()));
  const only = part.only ?? {};
  const unsupported = (ids: readonly string[] | undefined) =>
    (ids ?? []).some((id) => !supported.has(id.toLowerCase()));
  const limited = (name: 'requests' | 'scenarios', known: ReadonlySet<string>) =>
    (only[name] ?? []).flatMap((item, index) => {
      const at = `/environments/only/${name}/${index}`;
      if (!known.has(item.id)) return [{ path: `${at}/id`, code: 'conflict' as const }];
      return unsupported(item.environments) ? [{ path: `${at}/environments`, code: 'conflict' as const }] : [];
    });
  const probes = (['targetSampling', 'recordings'] as const)
    .filter((name) => unsupported(only[name]))
    .map((name) => ({ path: `/environments/only/${name}`, code: 'conflict' as const }));
  return [...limited('requests', requestIds(config)), ...limited('scenarios', scenarioIds(config)), ...probes];
}
export const partIssues = (config: Config, part: SuiteEnvironments): PartIssue[] => [
  ...environmentIssues(part),
  ...onlyIssues(config, part),
];
/** A part kept from the revision before, without what the new shared setup no longer has. */
export function prunedPart(config: Config, part: SuiteEnvironments): SuiteEnvironments {
  const requests = requestIds(config);
  const scenarios = scenarioIds(config);
  const only = part.only;
  if (!only) return part;
  const kept = (items: Limited | undefined, known: ReadonlySet<string>) => items?.filter((item) => known.has(item.id));
  return {
    ...part,
    only: {
      ...only,
      ...(only.requests ? { requests: kept(only.requests, requests)! } : {}),
      ...(only.scenarios ? { scenarios: kept(only.scenarios, scenarios)! } : {}),
    },
  };
}
/** Every file any environment may choose is pinned by the revision. */
export const filePins = (files: readonly SuiteFile[] | undefined): Pin[] =>
  (files ?? []).map(({ id, sha256, bytes }) => ({ id, sha256, bytes }));
/** Files a configuration names directly; a variable in their place is pinned through `filePins`. */
export function literalFiles(config: Config): Config {
  const given = (input: unknown) => typeof input === 'object' && input !== null;
  const datasets = list<{ input?: unknown; kind?: string }>(config.datasets);
  const requests = list<{ body?: { kind?: string; input?: unknown } }>(config.requests);
  return {
    datasets: datasets.filter((dataset) => given(dataset?.input)),
    requests: requests.filter((request) => request?.body?.kind === 'input' && given(request.body.input)),
  };
}
