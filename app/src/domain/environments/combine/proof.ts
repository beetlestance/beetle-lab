import { resolveEnvironment } from '../resolve.js';
import type { Resolution } from '../resolve.js';
import type { SuiteFile } from '../types.js';
import { comparable, difference, expected } from './expected.js';
import type { Renames } from './expected.js';
import type { Report } from './report.js';
import { suiteOf } from './shape.js';
import type { Secret } from './shape.js';
import type { CombineInput, CombineSource, Proposal } from './types.js';

const written = ({ provider, locator, version }: Secret): string =>
  `provider ${provider}, locator ${locator}${version === undefined ? '' : `, version ${version}`}`;
/** An environment must answer each secret name with exactly the reference the copy had. */
function secretProblems(report: Report, source: CombineSource, wanted: Secret[], found: Secret[]): boolean {
  const { name } = source.environment;
  let equal = true;
  for (const secret of wanted) {
    const other = found.find((item) => item.name === secret.name);
    if (other && written(other) === written(secret)) continue;
    equal = false;
    const problem = other
      ? `${name} answers secret ${secret.name} with something else than its copy`
      : `${name} has no reference named ${secret.name}`;
    const code = other ? 'secret_differs' : 'secret_missing';
    const message = `${problem}; set a reference there with ${written(secret)}`;
    report.problem(code, `/environments/${name}/secrets/${secret.name}`, message);
  }
  return equal;
}
function proveOne(report: Report, source: CombineSource, ids: Renames, resolution: Resolution): void {
  const { name } = source.environment;
  const wanted = expected(source.config, ids);
  const secretsEqual = secretProblems(report, source, suiteOf(wanted).secrets, resolution.config.secrets as Secret[]);
  const problems = resolution.problems.filter((item) => item.code !== 'secret_missing');
  for (const item of problems)
    report.problem(item.code, `/environments/${name}${item.path}`, `${name}: ${item.message}`);
  if (problems.length || !secretsEqual) return;
  const at = difference(comparable(wanted), comparable(resolution.config));
  if (at === null) return;
  const message = `${name} would not run what its copy runs: the two differ at ${at}`;
  report.problem('not_equal', `/environments/${name}${at}`, message);
}
/**
 * The safety rule of combining: resolved for each environment with the suite's own values alone, the proposal is the
 * configuration of that environment's copy. Anything else is a problem.
 */
export function prove(
  report: Report,
  input: CombineInput,
  proposal: Proposal,
  made: { renames: readonly Renames[]; files: SuiteFile[] },
): void {
  report.sources.forEach((source, index) => {
    const resolution = resolveEnvironment({
      config: proposal.config,
      part: { ...proposal.environments, files: made.files },
      environment: source.environment,
      levels: { organization: '', workspace: '', person: '' },
      secrets: input.secrets(source.environment.id),
    });
    if (!resolution.config.secrets) {
      for (const item of resolution.problems) report.problem(item.code, item.path, item.message);
      return;
    }
    proveOne(report, source, made.renames[index]!, resolution);
  });
}
