import { problem } from './types.js';
import type { Config, RunProblem, SuiteEnvironments } from './types.js';

export type ConfigRequest = { id: string; name: string; method: string; path: string; body?: { kind: string } };
export type ConfigScenario = { id: string; name: string };
export type ConfigSelection = { scenarioId: string; entries: { requestId: string }[] };
type Only = NonNullable<SuiteEnvironments['only']>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const objects = (value: unknown): boolean => Array.isArray(value) && value.every(isObject);

/** Enough of the k6 shape to choose requests and scenarios; the schema judges the rest once values are filled. */
export function usableShape(config: Config): boolean {
  const plan = config.loadPlan;
  return (
    [config.requests, config.selections, config.datasets, config.secrets].every(objects) &&
    (config.selections as ConfigSelection[]).every((selection) => objects(selection.entries)) &&
    isObject(plan) &&
    objects(plan.scenarios) &&
    objects(plan.slos)
  );
}
function runsHere(list: Only['requests'], environmentId: string): (id: string) => boolean {
  const limited = new Map((list ?? []).map((item) => [item.id, item.environments.map((id) => id.toLowerCase())]));
  return (id) => limited.get(id)?.includes(environmentId) ?? true;
}
function withoutProbes(config: Config, only: Only, environmentId: string): Config {
  const result = { ...config };
  for (const key of ['targetSampling', 'recordings'] as const)
    if (only[key] && !only[key].some((id) => id.toLowerCase() === environmentId)) delete result[key];
  return result;
}
/** The configuration one environment runs: what `only` leaves in it. */
export function selectFor(
  config: Config,
  only: Only | undefined,
  environment: string,
): { config: Config; problems: RunProblem[] } {
  const id = environment.toLowerCase();
  const plan = config.loadPlan as { scenarios: ConfigScenario[] };
  const request = runsHere(only?.requests, id);
  const scenario = runsHere(only?.scenarios, id);
  const scenarios = plan.scenarios.filter((item) => scenario(item.id));
  const kept = new Set(scenarios.map((item) => item.id));
  const selections = (config.selections as ConfigSelection[])
    .filter((selection) => kept.has(selection.scenarioId))
    .map((selection) => ({ ...selection, entries: selection.entries.filter((item) => request(item.requestId)) }));
  const problems = selections
    .filter((selection) => !selection.entries.length)
    .map(({ scenarioId }) => {
      const name = scenarios.find((item) => item.id === scenarioId)?.name ?? scenarioId;
      return problem('no_requests', `/scenarios/${name}`, `Scenario ${name} has no requests in this environment`);
    });
  if (!scenarios.length) problems.push(problem('no_requests', '/scenarios', 'No scenario runs in this environment'));
  const selected = {
    ...config,
    requests: (config.requests as ConfigRequest[]).filter((item) => request(item.id)),
    loadPlan: { ...plan, scenarios },
    selections,
  };
  return { config: withoutProbes(selected, only ?? {}, id), problems };
}
/** Names a template of this kind uses anywhere in the value. */
function used(value: unknown, pattern: RegExp): Set<string> {
  return new Set([...JSON.stringify(value).matchAll(pattern)].map((match) => match[1]!));
}
/**
 * The datasets and secret names the remaining requests need, so that what another environment uses is not required
 * here. A body read from a file may itself use data and secrets, which the configuration cannot show, so with one of
 * those every declared dataset and secret stays.
 */
export function withoutUnused(config: Config): Config {
  const requests = config.requests as ConfigRequest[];
  if (requests.some((request) => request.body?.kind === 'input')) return config;
  const text = { requests, readiness: config.readiness };
  const data = used(text, /\{\{data\.([A-Za-z_][A-Za-z0-9_-]*)\./g);
  const names = used(text, /\{\{secret\.([A-Za-z_][A-Za-z0-9_-]*)\}\}/g);
  return {
    ...config,
    datasets: (config.datasets as { id: string }[]).filter((dataset) => data.has(dataset.id)),
    secrets: (config.secrets as { name: string }[]).filter((secret) => names.has(secret.name)),
  };
}
/**
 * In a suite that supports a prod environment, a request that may write must say where it runs, so that adding one
 * can never reach prod unnoticed.
 */
export function unchosenWrites(config: Config, only: Only | undefined): RunProblem[] {
  const chosen = new Set(only?.requests?.map((item) => item.id));
  return (config.requests as ConfigRequest[])
    .filter((request) => request.method !== 'GET' && !chosen.has(request.id))
    .map((request) =>
      problem(
        'write_needs_only',
        `/requests/${request.id}`,
        `${request.name} may write: choose which environments it runs in`,
      ),
    );
}
