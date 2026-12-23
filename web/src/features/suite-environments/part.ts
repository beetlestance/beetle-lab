import type { Environment, SuiteRevision } from '@beetle/contracts/api';
import { isObj, objects, text } from '../suite-editor/model.js';
import type { Obj } from '../suite-editor/model.js';
import type { Config } from '../suites/draft.js';

export type Part = NonNullable<SuiteRevision['environments']>;
export type Entry = Part['environments'][number];
export type FileChoice = Entry['datasets'][number];
export type InputPin = Extract<FileChoice, { use: 'own' }>['input'];
/** The environment part while it is edited: the service may not be chosen yet. */
export type PartDraft = { service: string; environments: Entry[] };

export const draftOf = (part: Part | undefined): PartDraft =>
  part ? { service: part.service, environments: [...part.environments] } : { service: '', environments: [] };
/** What is saved: nothing when no environment is ticked. */
export const partOf = (draft: PartDraft): Part | null =>
  draft.environments.length ? { service: draft.service, environments: draft.environments } : null;
export const entryOf = (draft: PartDraft, environmentId: string) =>
  draft.environments.find((entry) => entry.environmentId.toLowerCase() === environmentId.toLowerCase());
export function replaceEntry(draft: PartDraft, environmentId: string, next: Entry | null): PartDraft {
  const others = draft.environments.filter((entry) => entry !== entryOf(draft, environmentId));
  if (!next) return { ...draft, environments: others };
  return entryOf(draft, environmentId)
    ? {
        ...draft,
        environments: draft.environments.map((entry) => (entry === entryOf(draft, environmentId) ? next : entry)),
      }
    : { ...draft, environments: [...others, next] };
}

export const requestIds = (config: Config) => objects(config.requests).map((request) => text(request.id));
/** Shared datasets that come from a file. */
export const fileDatasets = (config: Config) =>
  objects(config.datasets).filter((dataset) => dataset.kind === 'json' || dataset.kind === 'csv');
const fileBody = (request: Obj) => isObj(request.body) && request.body.kind === 'input';
export const fileBodies = (config: Config) => objects(config.requests).filter(fileBody);

/** A new environment runs every shared request and has chosen no file yet. */
export const newEntry = (config: Config, environmentId: string): Entry => ({
  environmentId,
  requests: requestIds(config),
  datasets: [],
  bodies: [],
});
/** Drops what the shared setup no longer has, as the server does for a part it carries forward. */
export function prunedDraft(config: Config, draft: PartDraft): PartDraft {
  const requests = new Set(requestIds(config));
  const datasets = new Set(fileDatasets(config).map((dataset) => text(dataset.id)));
  const bodies = new Set(fileBodies(config).map((request) => text(request.id)));
  return {
    service: draft.service,
    environments: draft.environments.map((entry) => ({
      environmentId: entry.environmentId,
      requests: entry.requests.filter((id) => requests.has(id)),
      datasets: entry.datasets.filter((choice) => datasets.has(choice.id)),
      bodies: entry.bodies.filter((choice) => bodies.has(choice.id)),
    })),
  };
}

const uses = (value: unknown, token: string) => JSON.stringify(value).includes(token);
/** The files and secrets the included requests need; a body read from a file may use any of them. */
export function needed(config: Config, entry: Entry) {
  const included = objects(config.requests).filter((request) => entry.requests.includes(text(request.id)));
  const any = included.some(fileBody);
  const probe = { included, readiness: config.readiness ?? null };
  return {
    bodies: included.filter(fileBody),
    datasets: fileDatasets(config).filter((dataset) => any || uses(probe, `{{data.${text(dataset.id)}.`)),
    secrets: objects(config.secrets).filter((secret) => any || uses(probe, `{{secret.${text(secret.name)}}}`)),
  };
}
function emptyScenarios(config: Config, entry: Entry): boolean {
  return objects(config.selections).some(
    (selection) => !objects(selection.entries).some((item) => entry.requests.includes(text(item.requestId))),
  );
}
function fileGaps(config: Config, entry: Entry): string[] {
  const need = needed(config, entry);
  const chosen = (choices: readonly FileChoice[], id: string) => choices.some((choice) => choice.id === id);
  return [
    ...need.datasets
      .filter((dataset) => !chosen(entry.datasets, text(dataset.id)))
      .map((dataset) => `Choose a file for dataset ${text(dataset.id)}`),
    ...need.bodies
      .filter((request) => !chosen(entry.bodies, text(request.id)))
      .map((request) => `Choose a file for the body of ${text(request.name)}`),
  ];
}
/** What is visibly missing while editing. The server's check of the saved revision is the authority. */
export function gaps(config: Config, service: string, environment: Environment, entry: Entry): string[] {
  const address = environment.services.some((item) => item.service === service);
  return [
    ...(service ? [] : ['Choose the service on the Shared tab']),
    ...(service && !address ? [`${environment.name} has no address for service ${service}`] : []),
    ...(emptyScenarios(config, entry) ? ['Every scenario needs at least one request here'] : []),
    ...fileGaps(config, entry),
    ...needed(config, entry)
      .secrets.filter((secret) => !environment.secrets.some((item) => item.name === text(secret.name)))
      .map((secret) => `${environment.name} has no reference for secret ${text(secret.name)}`),
  ];
}
