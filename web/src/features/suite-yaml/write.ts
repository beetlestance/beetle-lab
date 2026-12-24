import { Document, isMap, isScalar, isSeq, Scalar, visit } from 'yaml';
import { isObj, list } from '../suite-editor/model.js';
import type { Obj } from '../suite-editor/model.js';
import type { PartDraft } from '../suite-environments/part.js';
import type { Config } from '../suites/draft.js';
import { layout } from './layout.js';

/** An environment as YAML names it. */
export type Named = { id: string; name: string };
type Label = (id: string) => string;

function labelFor(names: readonly Named[]): Label {
  const known = new Map(names.map((item) => [item.id.toLowerCase(), item.name]));
  // An environment that has since been archived has no name here; its identifier stands for it.
  return (id) => known.get(id.toLowerCase()) ?? id;
}
function withOnly(value: unknown, environments: readonly string[] | undefined, label: Label): unknown {
  return environments && isObj(value) ? { ...value, only: environments.map(label) } : value;
}
function limited(items: unknown, only: PartDraft['only']['requests'], label: Label): unknown {
  if (!Array.isArray(items) || !only) return items;
  return list(items).map((item) =>
    withOnly(item, only.find((entry) => isObj(item) && entry.id === item.id)?.environments, label),
  );
}
/** The configuration and its environments part as one value, `only` beside what it limits. */
function documentOf(config: Config, part: PartDraft, label: Label): Obj {
  const next: Obj = { ...config };
  if (Array.isArray(next.requests)) next.requests = limited(next.requests, part.only.requests, label);
  if (isObj(next.loadPlan))
    next.loadPlan = { ...next.loadPlan, scenarios: limited(next.loadPlan.scenarios, part.only.scenarios, label) };
  for (const key of ['targetSampling', 'recordings'] as const)
    if (key in next) next[key] = withOnly(next[key], part.only[key], label);
  if (part.environments.length)
    next.environments = Object.fromEntries(
      part.environments.map((entry) => [label(entry.environmentId), entry.values ? { values: entry.values } : {}]),
    );
  return layout(next);
}
/** `.env` text reads as lines, and short `only` lists on one. */
function style(document: Document): void {
  visit(document, {
    Pair(_, pair) {
      if (!isScalar(pair.key)) return;
      if (pair.key.value === 'only' && isSeq(pair.value)) pair.value.flow = true;
      if (pair.key.value === 'environments' && isMap(pair.value))
        for (const entry of pair.value.items) {
          const values = isMap(entry.value) ? entry.value.get('values', true) : undefined;
          if (isScalar(values)) values.type = Scalar.BLOCK_LITERAL;
        }
    },
  });
}
export function toYaml(config: Config, part: PartDraft, names: readonly Named[]): string {
  const document = new Document(documentOf(config, part, labelFor(names)), {
    version: '1.2',
    schema: 'core',
    // Quotes what an older YAML reader would take for something else: no, on, 1:30, 2024-01-01.
    compat: 'yaml-1.1',
    aliasDuplicateObjects: false,
  });
  style(document);
  return document.toString({ lineWidth: 0, flowCollectionPadding: false });
}
