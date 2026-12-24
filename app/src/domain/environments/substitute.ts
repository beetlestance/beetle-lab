import { RUNNER_MAXIMUM_CONFIG_BYTES } from '@beetle/contracts';
import { safeRelativePath, validAddress } from './address.js';
import { VALUE_NAME } from './env-text.js';
import { fieldType } from './field-types.js';
import type { FieldType } from './field-types.js';
import { problem } from './types.js';
import type { Config, RunProblem, RunValue, SuiteFile } from './types.js';

/** `$${` writes a literal `${`; anything else between `${` and `}` must be a variable's name. */
const VARIABLE = /\$\$\{|\$\{([^{}]*)\}/g;
const WHOLE = /^\$\{([^{}]*)\}$/;
const IDENTITY_KEYS: readonly string[] = ['id', 'requestId', 'scenarioId'];
const PATHS = /^(requests\/\d+\/path|readiness\/path|targetSampling\/path|recordings\/\w+Path)$/;

export interface Substitution {
  readonly config: Config;
  readonly problems: RunProblem[];
  /** The values the configuration used, in the order first used. */
  readonly used: RunValue[];
  /** The uploaded files that variables chose. */
  readonly files: SuiteFile[];
  /** How large the filled configuration is, as JSON; counted while filling. */
  readonly bytes: number;
}
interface Context {
  readonly values: ReadonlyMap<string, RunValue>;
  readonly files: ReadonlyMap<string, SuiteFile>;
  readonly problems: RunProblem[];
  readonly used: Map<string, RunValue>;
  readonly chosen: Map<string, SuiteFile>;
  /** The filled size so far. Past the limit nothing more is filled, so no oversized string is ever built. */
  bytes: number;
}
const encoder = new TextEncoder();
const jsonBytes = (value: unknown): number => encoder.encode(JSON.stringify(value)).length;
const tooLarge = (context: Context) => context.bytes > RUNNER_MAXIMUM_CONFIG_BYTES;
/** One kind of problem is named this often at most, so that a large suite cannot make an unbounded list. */
const NAMED = 32;
function report(context: Context, found: RunProblem): void {
  if (context.problems.filter((item) => item.code === found.code).length < NAMED) context.problems.push(found);
}
function lookup(context: Context, name: string, path: string): string | null {
  if (tooLarge(context)) return null;
  if (!VALUE_NAME.test(name)) {
    const message = `\${${name.slice(0, 64)}} at /${path} is not a variable name; write $\${ for a literal \${`;
    report(context, problem('config_invalid', `/${path}`, message));
    return null;
  }
  const found = context.values.get(name);
  if (!found) {
    report(context, problem('value_missing', `/${path}`, `No value for ${name} (used at /${path})`));
    return null;
  }
  context.used.set(name, found);
  // The value's JSON text in place of `${name}`.
  context.bytes += jsonBytes(found.value) - 2 - (name.length + 3);
  return tooLarge(context) ? null : found.value;
}
const filled = (context: Context, value: string, path: string): string =>
  value.replace(VARIABLE, (whole, name: string | undefined) =>
    name === undefined ? '${' : (lookup(context, name, path) ?? whole),
  );
function fileFor(context: Context, name: string, path: string): unknown {
  const file = context.files.get(name);
  if (!file) {
    const message = `No file named ${name} is pinned by this revision; upload it and save the suite again`;
    report(context, problem('file_missing', `/${path}`, message));
    return name;
  }
  context.chosen.set(name, file);
  return { id: file.id, sha256: file.sha256, bytes: file.bytes };
}
const NUMBER = /^-?(0|[1-9][0-9]{0,15})(\.[0-9]{1,9})?$/;
function typed(context: Context, value: string, type: FieldType, path: string): unknown {
  if (type === 'input') return fileFor(context, value, path);
  if (type === 'number') return NUMBER.test(value) ? Number(value) : value;
  if (type === 'boolean') return value === 'true' ? true : value === 'false' ? false : value;
  return value;
}
/** A string that is only a variable takes its field's type; a text that contains one stays text. */
function text(context: Context, value: string, path: string, parent: unknown): unknown {
  const whole = WHOLE.exec(value);
  if (!whole) return usable(context, value, filled(context, value, path), path);
  const found = lookup(context, whole[1]!, path);
  if (found === null) return value;
  if (PATHS.test(path)) return usable(context, value, found, path);
  return typed(context, found, fieldType(path, parent), path);
}
/** A path that filling changed is held to the engine's rule; one still holding a `${` is left to the engine. */
function usable(context: Context, value: string, result: string, path: string): string {
  if (result !== value && PATHS.test(path) && !result.includes('${') && !safeRelativePath(result))
    report(context, problem('config_invalid', `/${path}`, `/${path} is not a usable path once filled in`));
  return result;
}
/**
 * Past this a path names no field the filling treats specially, and it stays as it is: a path as long as a key,
 * copied for every value under it, costs the square of the configuration.
 */
const PATH_CHARACTERS = 256;
function below(path: string, key: string | number): string {
  if (path.length >= PATH_CHARACTERS) return path;
  const next = path ? `${path}/${key}` : String(key);
  return next.length < PATH_CHARACTERS ? next : `${next.slice(0, PATH_CHARACTERS - 1)}\u2026`;
}
function walk(context: Context, value: unknown, path: string, parent: unknown): unknown {
  if (typeof value === 'string') return text(context, value, path, parent);
  if (Array.isArray(value)) return value.map((item, index) => walk(context, item, below(path, index), value));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      IDENTITY_KEYS.includes(key) ? item : walk(context, item, below(path, key), value),
    ]),
  );
}
function targetProblem(config: Config, context: Context): void {
  const target = config.target;
  if (context.used.size && typeof target === 'string' && !target.includes('${') && !validAddress(target))
    context.problems.push(problem('config_invalid', '/target', 'The target is not an http or https address'));
}
/** The filled configuration is held to the limit of a saved one. */
function sizeProblem(): RunProblem {
  const message = `With its values filled in the configuration is larger than ${RUNNER_MAXIMUM_CONFIG_BYTES} bytes`;
  return problem('config_invalid', '/config', message);
}
/** Every value in the configuration, filled. Secrets are left alone: the environment's references replace them. */
export function substitute(
  config: Config,
  values: ReadonlyMap<string, RunValue>,
  files: ReadonlyMap<string, SuiteFile>,
): Substitution {
  const { secrets, ...rest } = config;
  const context: Context = {
    values,
    files,
    problems: [],
    used: new Map(),
    chosen: new Map(),
    bytes: jsonBytes(config),
  };
  const walked = tooLarge(context) ? rest : (walk(context, rest, '', config) as Config);
  // Past the limit the half-filled configuration is dropped: the saved one stays, and only the size is reported.
  const over = tooLarge(context);
  const result = over ? config : { ...walked, secrets };
  if (!over) targetProblem(result, context);
  return {
    config: result,
    problems: over ? [sizeProblem()] : context.problems,
    used: [...context.used.values()],
    files: [...context.chosen.values()],
    bytes: context.bytes,
  };
}
