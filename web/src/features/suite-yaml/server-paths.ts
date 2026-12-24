import { isObj, objects, text } from '../suite-editor/model.js';
import type { Obj } from '../suite-editor/model.js';
import { runsIn } from '../suite-environments/part.js';
import type { Limit, PartDraft } from '../suite-environments/part.js';
import type { Config } from '../suites/draft.js';
import type { Named } from './write.js';

export type Environments = { draft: PartDraft; names: readonly Named[] };

const scenariosOf = (config: Config) => objects((config.loadPlan as Obj | undefined)?.scenarios);
const limit = (kind: 'requests' | 'scenarios', id: string): Limit => ({ kind, id, label: '', explicit: false });
/** The server numbers what one environment runs; this is that entry's place in the whole suite. */
function placeIn(config: Config, draft: PartDraft, environmentId: string, kind: 'requests' | 'scenarios', at: number) {
  const all = kind === 'requests' ? objects(config.requests) : scenariosOf(config);
  const here = all.filter((item) => runsIn(draft, limit(kind, text(item.id)), environmentId));
  return all.indexOf(here[at]!);
}
/** A pointer within one environment's refusal, in terms of the suite as written. */
function inEnvironment(rest: string, config: Config, environments: Environments, name: string): string {
  const id = environments.names.find((item) => item.name === name)?.id;
  const indexed = /^(?:\/config)?\/(requests|loadPlan\/scenarios)\/(\d+)(.*)$/.exec(rest);
  if (indexed) {
    const kind = indexed[1] === 'requests' ? 'requests' : 'scenarios';
    const at = id ? placeIn(config, environments.draft, id, kind, Number(indexed[2])) : -1;
    return at < 0 ? `/${indexed[1]}` : `/${indexed[1]}/${at}${indexed[3]}`;
  }
  // A limit of the environment is broken by the load.
  if (rest.startsWith('/limits/')) return '/loadPlan';
  const scenario = /^\/scenarios\/(.+)$/.exec(rest);
  if (scenario) return `/loadPlan/scenarios/${scenariosOf(config).findIndex((item) => item.name === scenario[1])}`;
  return rest.replace(/^\/config/, '') || `/environments/${name}`;
}
/** `/environments/only/requests/0/id`: the server numbers the `only` list, the YAML writes it beside the request. */
function onlyPath(rest: string, config: Config, draft: PartDraft): string {
  const [kind, at] = rest.split('/').slice(1);
  if (kind !== 'requests' && kind !== 'scenarios') return `/${kind}/only`;
  const id = draft.only[kind]?.[Number(at)]?.id;
  const all = kind === 'requests' ? objects(config.requests) : scenariosOf(config);
  const index = all.findIndex((item) => isObj(item) && item.id === id);
  const base = kind === 'requests' ? '/requests' : '/loadPlan/scenarios';
  return index < 0 ? base : `${base}/${index}/only`;
}
/** A request the server names by identifier rather than by position. */
function byId(path: string, config: Config): string {
  const named = /^\/requests\/([A-Za-z_][A-Za-z0-9_-]*)$/.exec(path);
  if (!named) return path;
  const index = objects(config.requests).findIndex((item) => item.id === named[1]);
  return index < 0 ? '/requests' : `/requests/${index}`;
}
/** Any field or problem path of a refused save as a pointer into the suite as the editor holds it. */
export function suitePath(path: string, config: Config, environments: Environments): string {
  const own = /^\/environments\/environments\/(\d+)(?:\/values(\/\d+)?)?/.exec(path);
  if (own) return `/environments/#${own[1]}${path.includes('/values') ? `/values${own[2] ?? ''}` : ''}`;
  if (path.startsWith('/environments/only/'))
    return onlyPath(path.slice('/environments/only'.length), config, environments.draft);
  const scoped = /^\/environments\/([^/]+)(\/.*)?$/.exec(path);
  if (scoped) return byId(inEnvironment(scoped[2] ?? '', config, environments, scoped[1]!), config);
  return byId(path.startsWith('/config') ? path.slice('/config'.length) : path, config);
}
