import type { Config } from '../types.js';

export type Item = Record<string, unknown> & { id: string };
export type Request = Item & { name: string; method: string };
export type Scenario = Item & { name: string };
export type Entry = Record<string, unknown> & { requestId: string };
export type Selection = { scenarioId: string; entries: Entry[] };
export type Secret = { name: string; provider: string; locator: string; version?: string };
export type Probe = Record<string, unknown> & { assertions?: Item[] };
/** A k6 configuration as a saved suite without environments holds it; the schema has passed it. */
export type Suite = {
  version: unknown;
  target: unknown;
  requests: Request[];
  datasets: Item[];
  secrets: Secret[];
  selections: Selection[];
  loadPlan: { version: unknown; scenarios: Scenario[]; slos: Item[] };
  readiness?: Probe;
  targetSampling?: Record<string, unknown>;
  recordings?: Record<string, unknown>;
};
export const suiteOf = (config: Config): Suite => config as unknown as Suite;
export const without = (item: object, key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(item).filter(([name]) => name !== key));

const repeated = (values: readonly string[]): boolean => new Set(values).size !== values.length;
/** A configuration whose identifiers each name one thing, with a selection for every scenario. */
export function distinctIds(suite: Suite): boolean {
  const scenarios = suite.loadPlan.scenarios.map((item) => item.id);
  const selected = suite.selections.map((item) => item.scenarioId);
  const lists = [
    suite.requests.map((item) => item.id),
    suite.datasets.map((item) => item.id),
    suite.secrets.map((item) => item.name),
    suite.loadPlan.slos.map((item) => item.id),
    ...suite.requests.map((item) => (item.assertions as Item[]).map((check) => check.id)),
    (suite.readiness?.assertions ?? []).map((check) => check.id),
    ...suite.selections.map((item) => item.entries.map((entry) => entry.requestId)),
    scenarios,
    selected,
  ];
  const known = new Set(suite.requests.map((item) => item.id));
  return (
    !lists.some(repeated) &&
    scenarios.length === selected.length &&
    scenarios.every((id) => selected.includes(id)) &&
    suite.selections.every((item) => item.entries.every((entry) => known.has(entry.requestId)))
  );
}
