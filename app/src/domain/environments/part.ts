import type { SuiteEnvironments } from '@beetle/contracts/api';
import type { Config, FileChoice, SuiteEnvironment } from './types.js';

export type PartIssue = { path: string; code: 'conflict' | 'scope' };

function ids(config: Config) {
  const requests = config.requests as { id: string; body?: { kind: string } }[];
  const datasets = config.datasets as { id: string; kind: string }[];
  return {
    requests: new Set(requests.map((request) => request.id)),
    datasets: new Set(datasets.filter((item) => item.kind === 'json' || item.kind === 'csv').map((item) => item.id)),
    bodies: new Set(requests.filter((request) => request.body?.kind === 'input').map((request) => request.id)),
  };
}
type Known = ReturnType<typeof ids>;

/** A part kept from the previous revision loses what the new shared setup no longer has. */
export function prunedPart(config: Config, part: SuiteEnvironments): SuiteEnvironments {
  const known = ids(config);
  return {
    service: part.service,
    environments: part.environments.map((entry) => ({
      environmentId: entry.environmentId,
      requests: entry.requests.filter((id) => known.requests.has(id)),
      datasets: entry.datasets.filter((choice) => known.datasets.has(choice.id)),
      bodies: entry.bodies.filter((choice) => known.bodies.has(choice.id)),
    })),
  };
}
function unknownOrRepeated(path: string, list: readonly string[], known: ReadonlySet<string>): PartIssue[] {
  return list.flatMap((id, index) =>
    known.has(id) && list.indexOf(id) === index ? [] : [{ path: `${path}/${index}`, code: 'conflict' as const }],
  );
}
const names = (choices: readonly FileChoice[]) => choices.map((choice) => choice.id);
function entryIssues(entry: SuiteEnvironment, at: string, known: Known): PartIssue[] {
  return [
    ...unknownOrRepeated(`${at}/requests`, entry.requests, known.requests),
    ...unknownOrRepeated(`${at}/datasets`, names(entry.datasets), known.datasets),
    ...unknownOrRepeated(`${at}/bodies`, names(entry.bodies), known.bodies),
  ];
}
/** A part sent with a save names only things the shared setup has, and each environment once. */
export function partIssues(config: Config, part: SuiteEnvironments): PartIssue[] {
  const known = ids(config);
  const environments = part.environments.map((entry) => entry.environmentId.toLowerCase());
  return part.environments.flatMap((entry, index) => {
    const at = `/environments/environments/${index}`;
    const twice = environments.indexOf(environments[index]!) !== index;
    return [
      ...(twice ? [{ path: `${at}/environmentId`, code: 'conflict' as const }] : []),
      ...entryIssues(entry, at, known),
    ];
  });
}
/** The files the environments bring of their own, which the revision holds beside the shared ones. */
export function environmentPins(part: SuiteEnvironments | undefined): { id: string; sha256: string; bytes: number }[] {
  return (part?.environments ?? [])
    .flatMap((entry) => [...entry.datasets, ...entry.bodies])
    .flatMap((choice) => (choice.use === 'own' ? [choice.input] : []));
}
