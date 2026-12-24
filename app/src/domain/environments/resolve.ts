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
  /** What is wrong with the shared setup's shape, values aside; a save that has checked it leaves this out. */
  readonly shape?: (config: Config) => RunProblem[];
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
/** What a preview shows and a run keeps of the values it used. */
const VALUES_USED = 256;
const VALUES_BYTES = 262_144;
function heldValues(used: readonly RunValue[]): { values: RunValue[]; problems: RunProblem[] } {
  const encoder = new TextEncoder();
  let bytes = 0;
  const fit = used.findIndex((value) => (bytes += encoder.encode(JSON.stringify(value)).length) > VALUES_BYTES);
  const values = used.slice(0, Math.min(VALUES_USED, fit < 0 ? used.length : fit));
  if (values.length === used.length) return { values, problems: [] };
  const message = `A configuration may use at most ${VALUES_USED} values, adding up to ${VALUES_BYTES / 1024} KiB`;
  return { values, problems: [problem('config_invalid', '/config', message)] };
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
/** No part of a configuration that cannot be resolved is passed on. */
const nothing = (problems: RunProblem[]): Resolution => ({
  config: {},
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
    return nothing([problem('not_listed', '/environmentId', `This suite does not support ${input.environment.name}`)]);
  const broken = input.shape?.(input.config) ?? [];
  if (broken.length) return nothing(broken);
  if (!usableShape(input.config))
    return nothing([problem('config_invalid', '/config', 'The configuration is not a k6 suite')]);
  const selected = selectFor(input.config, input.part.only, id);
  const needed = withoutUnused(selected.config);
  const values = mergeValues({ ...input.levels, suite: entry.values });
  const files = new Map((input.part.files ?? []).map((file) => [file.name, file]));
  const filled = substitute(needed, values, files);
  const secrets = environmentSecrets(filled.config, input);
  const config = { ...filled.config, secrets: secrets.secrets.map(asReference) };
  const writes = input.environment.type === 'prod' ? unchosenWrites(config, input.part.only) : [];
  const used = heldValues(filled.used);
  const problems = [...selected.problems, ...writes, ...filled.problems, ...used.problems, ...secrets.problems];
  return {
    config,
    inputManifest: problems.length ? [] : inputManifest(config),
    problems,
    values: used.values,
    secrets: secrets.secrets,
    files: filled.files,
    bytes: filled.bytes,
  };
}
