import { encodeJson, jsonNodeCount } from '@beetle/contracts';
import { SUITE_MAXIMUM_CONFIG_BYTES } from '@beetle/contracts/api';
import { usableShape } from '../select.js';
import type { SuiteFile } from '../types.js';
import type { Renames } from './expected.js';
import { prove } from './proof.js';
import { Report } from './report.js';
import { combineRequests } from './requests.js';
import type { Build } from './requests.js';
import { combineScenarios } from './scenarios.js';
import { distinctIds, suiteOf } from './shape.js';
import { combineShared } from './shared.js';
import type { Combination, CombineInput, Difference, Proposal } from './types.js';
import { Variables } from './variables.js';

export type { Combination, CombineInput, CombineProblem, CombineSource, Difference, Proposal } from './types.js';

/** A reply holds 65,536 JSON values; this leaves room for what goes with the configuration. */
const CONFIG_VALUES = 60_000;
/** The most `.env` text one environment's values may be. */
const VALUES_CHARACTERS = 262_144;

interface Composed {
  readonly proposal: Proposal;
  readonly renames: Renames[];
  readonly files: SuiteFile[];
}
function compose(build: Build): Composed {
  const shared = combineShared(build);
  const requests = combineRequests(build);
  const scenarios = combineScenarios(build, requests.ids);
  const { version, target, datasets, secrets, ...probes } = shared.config;
  const config = {
    version,
    target,
    requests: requests.requests,
    datasets,
    secrets,
    ...probes,
    loadPlan: { version: shared.plan.version, scenarios: scenarios.scenarios, slos: shared.plan.slos },
    selections: scenarios.selections,
  };
  const only = {
    ...(requests.only.length ? { requests: requests.only } : {}),
    ...(scenarios.only.length ? { scenarios: scenarios.only } : {}),
    ...shared.only,
  };
  const environments = build.report.sources.map(({ environment }, index) => ({
    environmentId: environment.id,
    values: build.variables.text(index),
  }));
  const renames = build.suites.map((_, source): Renames => ({
    requests: requests.ids[source]!,
    scenarios: scenarios.ids[source]!,
    rules: shared.ruleIds[source]!,
    checks: new Map([...requests.checks[source]!, ...shared.checkIds[source]!]),
  }));
  const part = { environments, ...(Object.keys(only).length ? { only } : {}) };
  return { proposal: { config, environments: part }, renames, files: [...build.chosen.values()] };
}
function fitsReply(config: Proposal['config']): boolean {
  try {
    encodeJson(config, SUITE_MAXIMUM_CONFIG_BYTES);
    return jsonNodeCount(config) <= CONFIG_VALUES;
  } catch {
    return false;
  }
}
function sizeProblems(build: Build, { proposal }: Composed): void {
  const { report, variables } = build;
  if (variables.overflow) report.problem('too_large', '/environments', 'An environment would need more than 64 values');
  if (proposal.environments.environments.some((entry) => entry.values.length > VALUES_CHARACTERS))
    report.problem('too_large', '/environments', 'The values of one environment would be too long');
  if (!report.problems.length && !fitsReply(proposal.config))
    report.problem('too_large', '/config', 'The combined configuration would be too large to save');
}
function answer(build: Build, proposal: Proposal | null): Combination {
  const { report, variables } = build;
  const values = variables.all.map((item): Difference => ({
    handled: 'variable',
    field: item.field,
    name: item.name,
    values: [...item.values].map(([source, value]) => ({
      environmentId: report.sources[source]!.environment.id,
      value,
    })),
  }));
  const others = report.differences.splice(0);
  const otherTotal = report.total;
  report.total = 0;
  // Values first, then what is limited or cannot be combined; the list is held to its bound.
  for (const item of [...others.filter((found) => found.handled === 'not_combinable'), ...values])
    report.difference(item);
  for (const item of others.filter((found) => found.handled !== 'not_combinable')) report.difference(item);
  return {
    proposal: report.problems.length ? null : proposal,
    differences: report.differences,
    differencesTotal: otherTotal + values.length,
    files: report.files,
    problems: report.problems,
  };
}
/** The sources' shape, before anything is built from them. */
function unreadable(report: Report): boolean {
  for (const [index, source] of report.sources.entries()) {
    if (usableShape(source.config) && distinctIds(suiteOf(source.config))) continue;
    const message = `The copy for ${report.names([index])} is not a suite with one id for each request, scenario and rule; save it again first`;
    report.problem('config_invalid', '/sources', message);
  }
  return report.problems.length > 0;
}
/**
 * One suite with environments from copies of a suite, one per environment. Pure and deterministic. A proposal is
 * returned only when every environment resolves to exactly its copy's configuration.
 */
export function combineSuites(input: CombineInput): Combination {
  const report = new Report(input.sources);
  const variables = new Variables(input.reserved);
  const chosen = new Map<string, SuiteFile>();
  const empty = { report, variables, chosen, files: input.files, suites: [] };
  if (unreadable(report)) return answer(empty, null);
  const needs: Build['needs'] = (source, content) =>
    report.file({ environmentId: report.sources[source]!.environment.id, ...content });
  const build: Build = { ...empty, needs, suites: input.sources.map((source) => suiteOf(source.config)) };
  const composed = compose(build);
  for (const file of report.files) {
    const source = report.sources.find((item) => item.environment.id === file.environmentId)!;
    const message = `Upload the file the ${source.environment.name} copy uses (sha256 ${file.sha256}) again under a name of its own, then combine again`;
    report.problem('file_needed', '/datasets', message);
  }
  sizeProblems(build, composed);
  if (!report.problems.length) prove(report, input, composed.proposal, composed);
  return answer(build, composed.proposal);
}
