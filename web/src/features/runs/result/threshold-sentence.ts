import type { EngineResult } from '@beetle/contracts';
import type { PlanRule } from '../live/plan.js';
import { ruleName } from '../live/model.js';
import { observedRuleValue, ruleUnit, ruleValue } from '../live/rule-units.js';

const operators = { '<': 'under', '<=': 'at most', '>': 'over', '>=': 'at least' } as const;
/** Only SLO verdicts describe pass/fail; discovery comparisons have inverted native semantics. */
export function thresholdSentence(
  result: { readonly thresholds: readonly EngineResult['thresholds'][number][] } | null,
  rules: readonly PlanRule[] = [],
): string | null {
  const slos = result?.thresholds.filter((threshold) => threshold.purpose === 'slo') ?? [];
  if (slos.length === 0) return null;
  const failed = slos.filter((threshold) => !threshold.passed);
  if (failed.length === 0)
    return result?.thresholds.some((threshold) => threshold.purpose === 'discovery')
      ? 'Every SLO threshold passed.'
      : 'Every threshold passed.';
  if (failed.length === 1) return failedSentence(failed[0]!, rules);
  const names = failed.slice(0, 3).map((threshold) => threshold.id);
  return `${failed.length} thresholds failed: ${names.join(', ')}${failed.length > 3 ? '…' : ''}.`;
}
function failedSentence(threshold: EngineResult['thresholds'][number], rules: readonly PlanRule[]): string {
  const matches = rules.filter((rule) => rule.id === threshold.id);
  const rule = matches.length === 1 ? matches[0] : undefined;
  const reading = threshold.reading;
  if (!rule || !reading || reading.metric !== rule.metric || reading.stat !== rule.stat)
    return `Threshold ${threshold.id} failed.`;
  const unit = ruleUnit(rule);
  const observed = observedRuleValue(unit, reading.value, rule.value);
  const breach = unit === null ? null : breachSide(rule.operator, reading.value, rule.value);
  if (!breach) return `${ruleName(rule)} failed: ${observed}; ${thresholdLimitText(rule)}.`;
  const bound = rule.operator.startsWith('<') ? 'limit' : 'minimum';
  return `${shortName(rule)} was ${observed}, ${breach} its ${ruleValue(unit, rule.value)} ${bound}.`;
}

/**
 * Where the reading sits against a bound it broke. Null when the recorded value would
 * appear to pass: the native verdict stays authoritative and the neutral form is used.
 */
function breachSide(operator: PlanRule['operator'], value: number, limit: number): 'over' | 'under' | 'at' | null {
  if (value === limit) return operator === '<' || operator === '>' ? 'at' : null;
  if (operator.startsWith('<')) return value > limit ? 'over' : null;
  return value < limit ? 'under' : null;
}

function shortName(rule: PlanRule): string {
  if (rule.metric === 'http_req_duration') return rule.stat;
  if (rule.metric === 'http_req_failed') return 'The failed-request rate';
  if (rule.metric === 'checks') return 'The check pass rate';
  return `${rule.metric} ${rule.stat}`;
}

export function thresholdLimitText(rule: Pick<PlanRule, 'metric' | 'stat' | 'operator' | 'value'>): string {
  return `limit ${operators[rule.operator]} ${ruleValue(ruleUnit(rule), rule.value)}`;
}
