import { inputManifest } from '../suites/index.js';
import { machineAddress } from './address.js';
import { planLoad } from './limits.js';
import type { PlanLoad } from './limits.js';
import { chooseFiles } from './files.js';
import type { ChosenFile } from './files.js';
import { substituteVariables } from './substitute.js';
import { problem } from './types.js';
import type { Config, EnvironmentSettings, Pin, RunProblem, SuiteEnvironment } from './types.js';
import type { SuiteEnvironments } from '@beetle/contracts/api';

type Request = { id: string; name: string; method: string; path: string; body?: { kind: string } };
type Selection = { scenarioId: string; entries: { requestId: string }[] };
type Secret = { name: string };

export interface ResolveInput {
  /** The revision's shared setup. */
  readonly config: Config;
  /** The revision's environment part. */
  readonly part: SuiteEnvironments;
  readonly environmentId: string;
  readonly settings: EnvironmentSettings;
}
export interface Resolution {
  /** The configuration an agent runs: an ordinary k6 configuration. Meaningful only without problems. */
  readonly config: Config;
  readonly inputManifest: Pin[];
  readonly problems: RunProblem[];
  readonly service: string;
  readonly address: string | null;
  readonly machineAddress: boolean;
  readonly requests: Request[];
  readonly files: ChosenFile[];
  readonly variables: EnvironmentSettings['variables'];
  readonly secrets: EnvironmentSettings['secrets'];
  readonly load: PlanLoad;
}

/** The requests this environment includes, and each scenario reduced to them. */
function includeRequests(config: Config, entry: SuiteEnvironment | undefined) {
  const included = new Set(entry?.requests ?? []);
  const requests = (config.requests as Request[]).filter((request) => included.has(request.id));
  const selections = (config.selections as Selection[]).map((selection) => ({
    ...selection,
    entries: selection.entries.filter((item) => included.has(item.requestId)),
  }));
  const scenarios = (config.loadPlan as { scenarios: { id: string; name: string }[] }).scenarios;
  const problems = selections
    .filter((selection) => !selection.entries.length)
    .map((selection) => {
      const name = scenarios.find((item) => item.id === selection.scenarioId)?.name ?? selection.scenarioId;
      return problem('no_requests', `/scenarios/${name}`, `Scenario ${name} has no requests in this environment`);
    });
  return { requests, selections, problems };
}
/** Names a template of this kind uses anywhere in the value. */
function used(value: unknown, pattern: RegExp): Set<string> {
  return new Set([...JSON.stringify(value).matchAll(pattern)].map((match) => match[1]!));
}
/**
 * The datasets and secret names the included requests need. A body read from a file may itself use data and secrets,
 * which the configuration cannot show, so with one of those every declared dataset and secret stays.
 */
function needed(config: Config, requests: readonly Request[]) {
  const datasets = config.datasets as { id: string }[];
  const secrets = config.secrets as Secret[];
  if (requests.some((request) => request.body?.kind === 'input')) return { datasets, secrets };
  const text = { requests, readiness: config.readiness };
  const data = used(text, /\{\{data\.([A-Za-z_][A-Za-z0-9_-]*)\./g);
  const names = used(text, /\{\{secret\.([A-Za-z_][A-Za-z0-9_-]*)\}\}/g);
  return {
    datasets: datasets.filter((dataset) => data.has(dataset.id)),
    secrets: secrets.filter((secret) => names.has(secret.name)),
  };
}
/** Every reference comes from the environment; the shared setup only declares the names. */
function environmentSecrets(declared: readonly Secret[], settings: EnvironmentSettings) {
  const problems: RunProblem[] = [];
  const secrets = declared.flatMap((secret) => {
    const found = settings.secrets.find((item) => item.name === secret.name);
    if (found) return [found];
    const message = `This environment has no reference for secret ${secret.name}`;
    problems.push(problem('secret_missing', `/secrets/${secret.name}`, message));
    return [];
  });
  return { secrets, problems };
}
function limitProblems(load: PlanLoad, settings: EnvironmentSettings): RunProblem[] {
  const { maxRequestsPerSecond: rate, maxDurationMs: duration } = settings.limits;
  const problems: RunProblem[] = [];
  const rateField = '/limits/maxRequestsPerSecond';
  if (rate !== null && load.peakRequestsPerSecond === null)
    problems.push(
      problem(
        'rate_unbounded',
        rateField,
        `Scenario ${load.unbounded.join(', ')} has a request without a wait, so its rate has no bound; this environment allows ${rate} a second`,
      ),
    );
  else if (rate !== null && load.peakRequestsPerSecond! > rate)
    problems.push(
      problem(
        'rate_limit',
        rateField,
        `Peak load is ${load.peakRequestsPerSecond} requests a second; this environment allows ${rate}`,
      ),
    );
  if (duration !== null && load.durationMs > duration)
    problems.push(
      problem(
        'duration_limit',
        '/limits/maxDurationMs',
        `The plan can take ${Math.ceil(load.durationMs / 1000)} s; this environment allows ${Math.floor(duration / 1000)} s`,
      ),
    );
  return problems;
}
function addressOf(input: ResolveInput) {
  const found = input.settings.services.find((item) => item.service === input.part.service);
  const problems = found
    ? []
    : [
        problem(
          'address_missing',
          '/services',
          `${input.settings.name} has no address for service ${input.part.service}`,
        ),
      ];
  return { address: found?.address ?? null, problems };
}
function listing(input: ResolveInput) {
  const id = input.environmentId.toLowerCase();
  const entry = input.part.environments.find((item) => item.environmentId.toLowerCase() === id);
  const problems = entry
    ? []
    : [problem('not_listed', '/environmentId', `This suite does not support ${input.settings.name}`)];
  return { entry, problems };
}
/**
 * One environment applied to a saved revision. Run creation, preview and export all use this and nothing else. It
 * never substitutes another environment's value or the shared one for something that is missing.
 */
export function resolveEnvironment(input: ResolveInput): Resolution {
  const { entry, problems: listed } = listing(input);
  const included = includeRequests(input.config, entry);
  const kept = needed(input.config, included.requests);
  const files = chooseFiles(entry, kept.datasets, included.requests);
  const secrets = environmentSecrets(kept.secrets, input.settings);
  const target = addressOf(input);
  const variables = new Map(input.settings.variables.map((item) => [item.name, item.value]));
  const filled = substituteVariables(
    {
      ...input.config,
      // The shared target belongs to no environment; without an address the run is refused.
      target: target.address ?? 'http://address.missing',
      requests: files.requests,
      selections: included.selections,
      datasets: files.datasets,
      secrets: secrets.secrets,
    },
    variables,
  );
  const load = planLoad(filled.config);
  const problems = [
    ...listed,
    // An environment the suite does not list has nothing else worth reporting.
    ...(entry
      ? [
          ...target.problems,
          ...included.problems,
          ...files.problems,
          ...secrets.problems,
          ...filled.problems,
          ...limitProblems(load, input.settings),
        ]
      : []),
  ];
  return {
    config: filled.config,
    inputManifest: problems.length ? [] : inputManifest(filled.config),
    problems,
    service: input.part.service,
    address: target.address,
    machineAddress: target.address !== null && machineAddress(target.address),
    requests: filled.config.requests as Request[],
    files: files.chosen,
    variables: input.settings.variables,
    secrets: secrets.secrets,
    load,
  };
}
