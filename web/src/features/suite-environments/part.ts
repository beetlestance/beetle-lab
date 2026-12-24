import type { Environment, SecretSummary, SuiteRevision, WorkspaceEnvironment } from '@beetle/contracts/api';
import { parseEnv } from '../environments/envText.js';
import { objects, text } from '../suite-editor/model.js';
import type { Obj } from '../suite-editor/model.js';
import type { Config } from '../suites/draft.js';

export type Part = NonNullable<SuiteRevision['environments']>;
export type Entry = Part['environments'][number];
export type Only = NonNullable<Part['only']>;
/** The environment part while it is edited. Files are filled by the server, so none are kept here. */
export type PartDraft = { environments: Entry[]; only: Only };
/** Something `only` can limit: a request, a scenario, target sampling or recordings. */
export type Limit = {
  kind: 'requests' | 'scenarios' | 'targetSampling' | 'recordings';
  id: string;
  label: string;
  /** It runs only where ticked: a request that may write, in a suite that supports prod. */
  explicit: boolean;
};

export const draftOf = (part: Part | undefined): PartDraft => ({
  environments: part ? [...part.environments] : [],
  only: part?.only ?? {},
});
const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
export const entryOf = (draft: PartDraft, environmentId: string) =>
  draft.environments.find((entry) => same(entry.environmentId, environmentId));
export function replaceEntry(draft: PartDraft, environmentId: string, next: Entry | null): PartDraft {
  const found = entryOf(draft, environmentId);
  if (!next) return { ...draft, environments: draft.environments.filter((entry) => entry !== found) };
  return {
    ...draft,
    environments: found
      ? draft.environments.map((entry) => (entry === found ? next : entry))
      : [...draft.environments, next],
  };
}
const supported = (draft: PartDraft) => draft.environments.map((entry) => entry.environmentId);
/** The environments `only` names for this, or undefined when it says nothing. */
function namedBy(only: Only, { kind, id }: Limit): readonly string[] | undefined {
  if (kind === 'requests' || kind === 'scenarios') return only[kind]?.find((item) => item.id === id)?.environments;
  return only[kind];
}
export function runsIn(draft: PartDraft, limit: Limit, environmentId: string): boolean {
  const named = namedBy(draft.only, limit);
  return named ? named.some((id) => same(id, environmentId)) : !limit.explicit;
}
/** The last environment something runs in cannot be unticked: there is no way to write "nowhere". */
export const lastOne = (draft: PartDraft, limit: Limit, environmentId: string) =>
  !limit.explicit &&
  runsIn(draft, limit, environmentId) &&
  supported(draft).filter((id) => runsIn(draft, limit, id)).length === 1;
function withNamed(only: Only, { kind, id }: Limit, environments: string[] | null): Only {
  const next: Only = { ...only };
  if (kind === 'requests' || kind === 'scenarios') {
    const others = (only[kind] ?? []).filter((item) => item.id !== id);
    next[kind] = environments ? [...others, { id, environments }] : others;
    if (!next[kind]!.length) delete next[kind];
  } else if (environments) next[kind] = environments;
  else delete next[kind];
  return next;
}
export function setRuns(draft: PartDraft, limit: Limit, environmentId: string, on: boolean): PartDraft {
  const current = namedBy(draft.only, limit) ?? (limit.explicit ? [] : supported(draft));
  const others = current.filter((id) => !same(id, environmentId));
  const next = on ? [...others, environmentId] : [...others];
  // Saying nothing means everywhere, except for what has to be chosen.
  const all = !limit.explicit && supported(draft).every((id) => next.some((item) => same(item, id)));
  return { ...draft, only: withNamed(draft.only, limit, all || !next.length ? null : next) };
}

const scenarios = (config: Config) => objects((config.loadPlan as Obj | undefined)?.scenarios);
export function limitsOf(config: Config, draft: PartDraft, environments: readonly Environment[]): Limit[] {
  const prod = supported(draft).some((id) => environments.find((item) => same(item.id, id))?.type === 'prod');
  return [
    ...objects(config.requests).map((request): Limit => ({
      kind: 'requests',
      id: text(request.id),
      label: `${text(request.method)} ${text(request.path)}`,
      explicit: prod && request.method !== 'GET',
    })),
    ...(scenarios(config).length > 1
      ? scenarios(config).map((item): Limit => ({
          kind: 'scenarios',
          id: text(item.id),
          label: `Scenario ${text(item.name)}`,
          explicit: false,
        }))
      : []),
    ...(config.targetSampling
      ? [{ kind: 'targetSampling', id: 'sampling', label: 'Target sampling', explicit: false } as const]
      : []),
    ...(config.recordings
      ? [{ kind: 'recordings', id: 'recordings', label: 'Profile recording', explicit: false } as const]
      : []),
  ];
}
/** Drops what the shared setup no longer has, as the server does for a part it carries forward. */
export function prunedDraft(config: Config, draft: PartDraft): PartDraft {
  const known = {
    requests: new Set(objects(config.requests).map((item) => text(item.id))),
    scenarios: new Set(scenarios(config).map((item) => text(item.id))),
  };
  const only = { ...draft.only };
  for (const kind of ['requests', 'scenarios'] as const)
    if (only[kind]) only[kind] = only[kind].filter((item) => known[kind].has(item.id));
  return { environments: draft.environments, only };
}
/** What is saved: nothing when no environment is ticked. `only` names supported environments alone. */
export function partOf(draft: PartDraft): Part | null {
  if (!draft.environments.length) return null;
  const kept = (ids: readonly string[]) => ids.filter((id) => !!entryOf(draft, id));
  const only: Only = {};
  for (const kind of ['requests', 'scenarios'] as const) {
    const items = (draft.only[kind] ?? [])
      .map((item) => ({ id: item.id, environments: kept(item.environments) }))
      .filter((item) => item.environments.length);
    if (items.length) only[kind] = items;
  }
  for (const kind of ['targetSampling', 'recordings'] as const) {
    const ids = kept(draft.only[kind] ?? []);
    if (ids.length) only[kind] = ids;
  }
  return { environments: draft.environments, ...(Object.keys(only).length ? { only } : {}) };
}
/** Limited to environments the suite no longer supports: saving would quietly widen it, so it is chosen again. */
export function stranded(config: Config, draft: PartDraft): string {
  if (!draft.environments.length) return '';
  const lost = limitsOf(config, draft, []).find((limit) => {
    const named = namedBy(draft.only, limit);
    return named && !named.some((id) => !!entryOf(draft, id));
  });
  return lost
    ? `${lost.label} is set to run only in an environment this suite no longer supports. Tick where it runs on an environment tab.`
    : '';
}

/** The `${NAME}` names the configuration uses in one environment. */
function namesUsed(config: Config, draft: PartDraft, environmentId: string, limits: readonly Limit[]): string[] {
  const off = new Set(
    limits.filter((item) => item.kind === 'requests' && !runsIn(draft, item, environmentId)).map((item) => item.id),
  );
  const here = { ...config, requests: objects(config.requests).filter((item) => !off.has(text(item.id))) };
  const found = JSON.stringify(here).matchAll(/(?<!\$)\$\{([A-Z][A-Z0-9_]*)\}/g);
  return [...new Set([...found].map((match) => match[1]!))];
}
/** What the editor can see is wrong in one environment, and what it could not check. */
export type Gaps = { missing: string[]; unknown: string[] };
/** `stored` is what Lab holds for this environment, or undefined while that is not known. */
function secretGaps(config: Config, item: WorkspaceEnvironment, stored: readonly SecretSummary[] | undefined): Gaps {
  const { environment } = item;
  const references = new Set([...environment.secrets, ...item.secrets].map((secret) => secret.name));
  const result: Gaps = { missing: [], unknown: [] };
  for (const secret of objects(config.secrets)) {
    const name = text(secret.name);
    if (references.has(name)) continue;
    if (!stored) {
      result.unknown.push(name);
      continue;
    }
    // A person's own counts in a local environment only; the shared ones come first.
    const levels = ['workspace', 'organization', ...(environment.type === 'local' ? ['person'] : [])];
    const found = levels.flatMap((level) => stored.filter((one) => one.name === name && one.level === level))[0];
    if (!found) result.missing.push(`No stored secret or reference named ${name}`);
    else if (!found.readable) result.missing.push(`Stored secret ${name} cannot be read: set it again`);
  }
  return result;
}
/** What is visibly missing while editing. The server's check of the saved revision is the authority. */
export function gaps(
  config: Config,
  draft: PartDraft,
  item: WorkspaceEnvironment,
  stored: readonly SecretSummary[] | undefined,
): Gaps {
  const { environment } = item;
  const entry = entryOf(draft, environment.id);
  if (!entry) return { missing: [], unknown: [] };
  const set = new Set([environment.values, item.values, entry.values].flatMap((value) => [...parseEnv(value).keys()]));
  const person = environment.type === 'local' ? ' (each person can set their own)' : '';
  const values = namesUsed(config, draft, environment.id, limitsOf(config, draft, [environment]))
    .filter((name) => !set.has(name))
    .map((name) => `No value for ${name}${person}`);
  const secrets = secretGaps(config, item, stored);
  return { missing: [...values, ...secrets.missing], unknown: secrets.unknown };
}
