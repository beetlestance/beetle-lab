import { inputManifest } from '../suites/index.js';
import { selectFor, unchosenWrites, usableShape, withoutUnused } from './select.js';
import { substitute } from './substitute.js';
import { problem } from './types.js';
import type { Config, EnvironmentType, Pin, RunProblem, RunValue, SuiteEnvironments, SuiteFile } from './types.js';
import { mergeSecrets, mergeValues } from './values.js';
import type { LeveledSecret, LevelValues } from './values.js';
import type { SecretReference } from './types.js';

export interface ResolveInput {
  /** The revision's shared setup, with its variables. */
  readonly config: Config;
  /** The revision's environment part. */
  readonly part: SuiteEnvironments;
  readonly environment: { readonly id: string; readonly name: string; readonly type: EnvironmentType };
  /** Everything but the suite's own values, which come from the part. */
  readonly levels: Omit<LevelValues, 'suite'>;
  readonly secrets: { organization: readonly SecretReference[]; workspace: readonly SecretReference[] };
}
export interface Resolution {
  /** The configuration an agent runs: an ordinary k6 configuration. Meaningful only without problems. */
  readonly config: Config;
  readonly inputManifest: Pin[];
  readonly problems: RunProblem[];
  readonly values: RunValue[];
  readonly secrets: LeveledSecret[];
  readonly files: SuiteFile[];
  /** How much filling it took, as JSON bytes; a save counts these across its environments. */
  readonly bytes: number;
}
/** Every reference comes from the organization or the workspace; the shared setup only declares the names. */
function environmentSecrets(config: Config, input: ResolveInput) {
  const known = mergeSecrets(input.secrets.organization, input.secrets.workspace);
  const problems: RunProblem[] = [];
  const secrets = (config.secrets as { name: string }[]).flatMap(({ name }) => {
    const found = known.get(name);
    if (found) return [found];
    const message = `${input.environment.name} has no reference for secret ${name}`;
    problems.push(problem('secret_missing', `/secrets/${name}`, message));
    return [];
  });
  return { secrets, problems };
}
const nothing = (input: ResolveInput, problems: RunProblem[]): Resolution => ({
  config: input.config,
  inputManifest: [],
  problems,
  values: [],
  secrets: [],
  files: [],
  bytes: 0,
});
/**
 * One environment applied to a saved revision. Saving, preview, runs and export all use this and nothing else. It
 * never puts another environment's value or a default in place of something that is missing.
 */
/** A secret reference as the configuration holds it: without the level it came from. */
const asReference = ({ name, provider, locator, version }: SecretReference) => ({
  name,
  provider,
  locator,
  ...(version === undefined ? {} : { version }),
});
export function resolveEnvironment(input: ResolveInput): Resolution {
  const id = input.environment.id.toLowerCase();
  const entry = input.part.environments.find((item) => item.environmentId.toLowerCase() === id);
  if (!entry)
    return nothing(input, [
      problem('not_listed', '/environmentId', `This suite does not support ${input.environment.name}`),
    ]);
  if (!usableShape(input.config))
    return nothing(input, [problem('config_invalid', '/config', 'The configuration is not a k6 suite')]);
  const selected = selectFor(input.config, input.part.only, id);
  const needed = withoutUnused(selected.config);
  const values = mergeValues({ ...input.levels, suite: entry.values });
  const files = new Map((input.part.files ?? []).map((file) => [file.name, file]));
  const filled = substitute(needed, values, files);
  const secrets = environmentSecrets(filled.config, input);
  const config = { ...filled.config, secrets: secrets.secrets.map(asReference) };
  const writes = input.environment.type === 'prod' ? unchosenWrites(config, input.part.only) : [];
  const problems = [...selected.problems, ...writes, ...filled.problems, ...secrets.problems];
  return {
    config,
    inputManifest: problems.length ? [] : inputManifest(config),
    problems,
    values: filled.used,
    secrets: secrets.secrets,
    files: filled.files,
    bytes: filled.bytes,
  };
}
