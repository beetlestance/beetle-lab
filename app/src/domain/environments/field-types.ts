/** What a string that is only a variable has to become, from where it sits in a k6 configuration. */
export type FieldType = 'number' | 'boolean' | 'input' | 'text';

const SCENARIO_NUMBERS =
  /^loadPlan\/scenarios\/\d+\/(rate|startRate|maxRate|stepRate|preAllocatedVUs|maxVUs|vus|startVUs|iterations)$/;
const NUMBERS: readonly RegExp[] = [
  SCENARIO_NUMBERS,
  /^loadPlan\/scenarios\/\d+\/stages\/\d+\/target$/,
  /^loadPlan\/scenarios\/\d+\/stopRule\/value$/,
  /^loadPlan\/slos\/\d+\/value$/,
  /^selections\/\d+\/entries\/\d+\/(weight|maxIterationsPerVu|wait\/(durationMs|jitterMs))$/,
  /^readiness\/(attempts|intervalMs|timeoutMs|wallBudgetMs|expectedStatus)$/,
  /^targetSampling\/(intervalMs|timeoutMs|cooldownMs)$/,
  /^datasets\/\d+\/(start|end|step)$/,
];
const INPUTS = /^(datasets\/\d+\/input|requests\/\d+\/body\/input)$/;
const CHECK = /^(requests\/\d+\/assertions|readiness\/assertions)\/\d+\/(required|value)$/;
const NUMBER_CHECKS = ['statusEq', 'statusFamily', 'jsonCompare'];

export function fieldType(path: string, parent: unknown): FieldType {
  if (NUMBERS.some((pattern) => pattern.test(path))) return 'number';
  if (INPUTS.test(path)) return 'input';
  const check = CHECK.exec(path);
  if (!check) return 'text';
  if (check[2] === 'required') return 'boolean';
  return NUMBER_CHECKS.includes((parent as { kind?: string }).kind ?? '') ? 'number' : 'text';
}
