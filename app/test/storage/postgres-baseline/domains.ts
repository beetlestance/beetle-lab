import { expressionCases } from './expression-cases.js';
import { expressionCasesB } from './expression-cases-b.js';
import { expressionCasesC } from './expression-cases-c.js';
import { baseRows } from './fixture.js';
import type { FixtureRow } from './fixture-b.js';
import { baseRowsB } from './fixture-b.js';
import { baseRowsC } from './fixture-c.js';
import type { ExpressionCase } from './expression-cases.js';
import type { TriggerCase } from './trigger-cases.js';
import { triggerCases } from './trigger-cases.js';
import { triggerCasesB } from './trigger-cases-b.js';
import { triggerCasesC } from './trigger-cases-c.js';
import { oidcOwnerCases } from './trigger-cases-oidc.js';
import { automationTokenCases } from './trigger-cases-automation-token.js';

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
}

export const domainSuites: readonly DomainSuite[] = [
  { name: 'a', baseRows, cases: [...triggerCases, ...oidcOwnerCases, ...automationTokenCases], expressions: expressionCases },
  { name: 'b', baseRows: [...baseRows, ...baseRowsB], cases: triggerCasesB, expressions: expressionCasesB },
  { name: 'c', baseRows: [...baseRows, ...baseRowsB, ...baseRowsC], cases: triggerCasesC, expressions: expressionCasesC },
];

/** `<script> <container> [domain]`: the domain named by the second argument, `a` by default. */
export function domainArgument(): DomainSuite {
  const name = process.argv[3] ?? 'a';
  const suite = domainSuites.find((item) => item.name === name);
  if (!suite) throw new Error(`Unknown baseline domain: ${name}`);
  return suite;
}
