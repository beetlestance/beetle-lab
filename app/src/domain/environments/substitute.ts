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
}
interface Context {
  readonly values: ReadonlyMap<string, RunValue>;
  readonly files: ReadonlyMap<string, SuiteFile>;
  readonly problems: RunProblem[];
  readonly used: Map<string, RunValue>;
  readonly chosen: Map<string, SuiteFile>;
}
function lookup(context: Context, name: string, path: string): string | null {
  if (!VALUE_NAME.test(name)) {
    const message = `\${${name}} at /${path} is not a variable name; write $\${ for a literal \${`;
    context.problems.push(problem('config_invalid', `/${path}`, message));
    return null;
  }
  const found = context.values.get(name);
  if (!found) {
    context.problems.push(problem('value_missing', `/${path}`, `No value for ${name} (used at /${path})`));
    return null;
  }
  context.used.set(name, found);
  return found.value;
}
const filled = (context: Context, value: string, path: string): string =>
  value.replace(VARIABLE, (whole, name: string | undefined) =>
    name === undefined ? '${' : (lookup(context, name, path) ?? whole),
  );
function fileFor(context: Context, name: string, path: string): unknown {
  const file = context.files.get(name);
  if (!file) {
    const message = `No file named ${name} is pinned by this revision; upload it and save the suite again`;
    context.problems.push(problem('file_missing', `/${path}`, message));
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
  if (whole) {
    const found = lookup(context, whole[1]!, path);
    return found === null ? value : typed(context, found, fieldType(path, parent), path);
  }
  const result = filled(context, value, path);
  if (result !== value && PATHS.test(path) && !result.includes('${') && !safeRelativePath(result))
    context.problems.push(problem('config_invalid', `/${path}`, `/${path} is not a usable path once filled in`));
  return result;
}
function walk(context: Context, value: unknown, path: string, parent: unknown): unknown {
  if (typeof value === 'string') return text(context, value, path, parent);
  if (Array.isArray(value)) return value.map((item, index) => walk(context, item, `${path}/${index}`, value));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      const at = path ? `${path}/${key}` : key;
      return [key, IDENTITY_KEYS.includes(key) ? item : walk(context, item, at, value)];
    }),
  );
}
function targetProblem(config: Config, context: Context): void {
  const target = config.target;
  if (context.used.size && typeof target === 'string' && !target.includes('${') && !validAddress(target))
    context.problems.push(problem('config_invalid', '/target', 'The target is not an http or https address'));
}
/** Every value in the configuration, filled. Secrets are left alone: the environment's references replace them. */
export function substitute(
  config: Config,
  values: ReadonlyMap<string, RunValue>,
  files: ReadonlyMap<string, SuiteFile>,
): Substitution {
  const context: Context = { values, files, problems: [], used: new Map(), chosen: new Map() };
  const { secrets, ...rest } = config;
  const result = { ...(walk(context, rest, '', config) as Config), secrets };
  targetProblem(result, context);
  return {
    config: result,
    problems: context.problems,
    used: [...context.used.values()],
    files: [...context.chosen.values()],
  };
}
