import { domainCAfterB } from '../../../src/adapters/outbound/postgres/baseline/index.js';
import { expressionCases } from './expression-cases.js';
import { expressionCasesC } from './expression-cases-c.js';
import { baseRows } from './fixture.js';
import type { FixtureRow } from './fixture-c.js';
import { baseRowsC } from './fixture-c.js';
import type { ExpressionCase } from './expression-cases.js';
import type { TriggerCase } from './trigger-cases.js';
import { triggerCases } from './trigger-cases.js';
import { triggerCasesC } from './trigger-cases-c.js';

/**
 * The parity suite of each built baseline domain: its committed base rows (a later domain's
 * rows follow the earlier ones), its trigger cases and the dialect expression cases it added.
 * Snapshots are `domain-<name>.shape.json` and `domain-<name>.trigger-parity.json`.
 */
export interface DomainSuite {
  readonly name: string;
  readonly baseRows: readonly FixtureRow[];
  readonly cases: readonly TriggerCase[];
  readonly expressions: readonly ExpressionCase[];
  /** FKs the shape test leaves out until their (b) parents are built (`domainCAfterB`). */
  readonly heldBackForeignKeys?: readonly { readonly table: string; readonly columns: string }[];
}

export const domainSuites: readonly DomainSuite[] = [
  { name: 'a', baseRows, cases: triggerCases, expressions: expressionCases },
  {
    name: 'c',
    baseRows: [...baseRows, ...baseRowsC],
    cases: triggerCasesC,
    expressions: expressionCasesC,
    heldBackForeignKeys: domainCAfterB.foreignKeys,
  },
];

/** `<script> <container> [domain]`: the domain named by the second argument, `a` by default. */
export function domainArgument(): DomainSuite {
  const name = process.argv[3] ?? 'a';
  const suite = domainSuites.find((item) => item.name === name);
  if (!suite) throw new Error(`Unknown baseline domain: ${name}`);
  return suite;
}
