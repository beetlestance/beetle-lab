import { originOf, validAddress } from './address.js';
import { hasLoneSurrogate, problem } from './types.js';
import type { Config, EnvironmentType, RunProblem, RunValue, SecretReference } from './types.js';

/** A secret Lab stores, as resolving knows it: never its value. */
export interface StoredSecretRef {
  readonly id: string;
  readonly name: string;
  readonly level: 'organization' | 'workspace' | 'person';
  readonly destination: string;
  /** Counts the values set; a new one changes what a preview showed. */
  readonly version: number;
  /** False when the value holds a line break or another control character, which no header can carry. */
  readonly singleLine: boolean;
  /** False when it was encrypted with another key than the one this installation has now. */
  readonly readable: boolean;
}
export interface LeveledSecret extends SecretReference {
  readonly level: StoredSecretRef['level'];
}

export const SECRET_VALUE_BYTES = 16_384;
const DESTINATION_CHARACTERS = 200;

/** `scheme://host[:port]` in one spelling, or null for anything else: no user, path, query or fragment. */
export function canonicalDestination(text: string): string | null {
  // No userinfo, and no `*`: a destination is one address, never a pattern.
  if (text.length > DESTINATION_CHARACTERS || !validAddress(text) || /[@*]/.test(text)) return null;
  if (!/^https?:\/\/[^/]+\/?$/i.test(text)) return null;
  return originOf(text);
}
/** Text that can be stored, sent and rendered: not empty, bounded, whole characters and no NUL. */
export function usableSecretValue(value: string): boolean {
  const bytes = Buffer.byteLength(value);
  return bytes > 0 && bytes <= SECRET_VALUE_BYTES && !value.includes('\0') && !hasLoneSurrogate(value);
}

/** What a header can carry: no control character, tab and line breaks among them. The k6 runtime holds the same rule. */
export function fitsHeader(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 31 || code === 127) return false;
  }
  return true;
}

type Addressed = { id?: unknown; path?: unknown; query?: unknown; headers?: unknown };
const mentions = (value: unknown): boolean => typeof value === 'string' && value.includes('{{secret.');
const entries = (value: unknown): [string, unknown][] =>
  value !== null && typeof value === 'object' ? Object.entries(value) : [];

/**
 * A secret never travels in an address, where servers and proxies write it down. A stored suite that has one there
 * still opens; it cannot start.
 */
export function secretAddressProblems(config: Config): RunProblem[] {
  const list = Array.isArray(config.requests) ? (config.requests as Addressed[]) : [];
  const found = list.flatMap((request) => {
    const inAddress = mentions(request?.path) || entries(request?.query).some(([, value]) => mentions(value));
    if (!inAddress) return [];
    const message = 'A secret may be used in a header or a body only, never in the path or the query';
    return [problem('secret_unsupported', `/requests/${String(request.id)}`, message)];
  });
  if (mentions((config.readiness as Addressed | undefined)?.path))
    found.push(problem('secret_unsupported', '/readiness/path', 'A secret may not be used in the readiness path'));
  return found.slice(0, 8);
}

/** A value that no header can carry is refused before load starts, never trimmed. The value is not part of the answer. */
export function headerSecretProblems(config: Config, unfit: readonly string[]): RunProblem[] {
  const list = Array.isArray(config.requests) ? (config.requests as Addressed[]) : [];
  return unfit.flatMap((name) => {
    const token = `{{secret.${name}}}`;
    const used = list.find((request) =>
      entries(request?.headers).some(([, value]) => typeof value === 'string' && value.includes(token)),
    );
    if (!used) return [];
    const message = `Secret ${name} holds a line break or control character, so no header can carry it: set it again without (a body can use it as it is)`;
    return [problem('secret_unsupported', `/requests/${String(used.id)}`, message)];
  });
}

export interface SecretSources {
  readonly organization: readonly SecretReference[];
  readonly workspace: readonly SecretReference[];
  /** What Lab stores for this environment: the organisation's, the workspace's and the starting person's own. */
  readonly stored: readonly StoredSecretRef[];
}
interface Choice {
  readonly secret: LeveledSecret;
  readonly stored: StoredSecretRef | null;
}
type Refusal = { readonly code: RunProblem['code']; readonly message: string };

/** A stored secret as the run's configuration names it. */
const asChoice = (stored: StoredSecretRef): Choice => ({
  stored,
  secret: {
    name: stored.name,
    provider: 'lab',
    locator: stored.id,
    version: `${stored.version}@${stored.destination}`,
    level: stored.level,
  },
});
/** The workspace's overrides the organisation's, as with every reference. */
function referenceFor(name: string, sources: SecretSources): Choice | null {
  const own = sources.workspace.find((secret) => secret.name === name);
  if (own) return { stored: null, secret: { ...own, level: 'workspace' } };
  const shared = sources.organization.find((secret) => secret.name === name);
  return shared ? { stored: null, secret: { ...shared, level: 'organization' } } : null;
}
/** Two things answering to one name, which a person resolves; Lab never chooses between them silently. */
function conflictOf(
  name: string,
  found: { shared: boolean; personal: boolean; reference: boolean; value: boolean },
): Refusal | null {
  const conflict = (message: string): Refusal => ({ code: 'secret_conflict', message });
  const { shared, personal, reference, value } = found;
  if (personal && (shared || reference))
    return conflict(`You have your own secret ${name} and an administrator sets one too: delete yours`);
  if (shared && reference) return conflict(`${name} is both a stored secret and a secret reference: remove one`);
  if ((shared || personal) && value) return conflict(`${name} is both an ordinary value and a secret: rename one`);
  return null;
}
function storedChoice(kept: StoredSecretRef): Choice | Refusal {
  if (kept.readable) return asChoice(kept);
  const message = `Secret ${kept.name} cannot be read with this installation's key: set it again`;
  return { code: 'secret_unavailable', message };
}
/** Exactly one thing may answer to a name. */
function choose(name: string, sources: SecretSources, values: ReadonlyMap<string, RunValue>): Choice | Refusal {
  const stored = (level: StoredSecretRef['level']) =>
    sources.stored.find((secret) => secret.name === name && secret.level === level);
  const shared = stored('workspace') ?? stored('organization');
  const personal = stored('person');
  const reference = referenceFor(name, sources);
  const found = { shared: !!shared, personal: !!personal, reference: !!reference, value: values.has(name) };
  const conflict = conflictOf(name, found);
  if (conflict) return conflict;
  const kept = shared ?? personal;
  if (kept) return storedChoice(kept);
  if (reference?.secret.provider === 'lab')
    return { code: 'config_invalid', message: `The reference for ${name} names a provider that only Lab may set` };
  return reference ?? { code: 'secret_missing', message: '' };
}
type Sent = { id?: unknown; headers?: unknown };
/** Where the run sends what it renders: every stored secret must be allowed to go there. */
function destinationProblems(config: Config, secrets: readonly Choice[]): RunProblem[] {
  const stored = secrets.flatMap((choice) => (choice.stored ? [choice.stored] : []));
  if (!stored.length) return [];
  const origin = typeof config.target === 'string' ? originOf(config.target) : null;
  const problems = stored
    .filter((secret) => secret.destination !== origin)
    .map((secret) => {
      const message = `Secret ${secret.name} may only be sent to ${secret.destination}, not to this run's address`;
      return problem('secret_destination', `/secrets/${secret.name}`, message);
    });
  const list = Array.isArray(config.requests) ? (config.requests as Sent[]) : [];
  for (const request of list)
    if (entries(request.headers).some(([name]) => name.toLowerCase() === 'host'))
      problems.push(
        problem('secret_destination', `/requests/${String(request.id)}`, 'A run with a secret may not set Host'),
      );
  return problems.slice(0, 8);
}
/** Every declared name answered, or why not. The shared setup only declares names. */
export function environmentSecrets(input: {
  config: Config;
  sources: SecretSources;
  values: ReadonlyMap<string, RunValue>;
  environment: { readonly name: string; readonly type: EnvironmentType };
}): { secrets: LeveledSecret[]; problems: RunProblem[] } {
  const { config, environment, values } = input;
  // A person's own secrets count in a local environment only.
  const stored = input.sources.stored.filter((secret) => environment.type === 'local' || secret.level !== 'person');
  const sources = { ...input.sources, stored };
  const chosen: Choice[] = [];
  const problems: RunProblem[] = [];
  for (const { name } of config.secrets as { name: string }[]) {
    const found = choose(name, sources, values);
    if ('secret' in found) {
      chosen.push(found);
      continue;
    }
    const message = found.message || `${environment.name} has no secret or reference named ${name}`;
    problems.push(problem(found.code, `/secrets/${name}`, message));
  }
  problems.push(...destinationProblems(config, chosen));
  const unfit = chosen.flatMap((choice) => (choice.stored?.singleLine === false ? [choice.secret.name] : []));
  problems.push(...headerSecretProblems(config, unfit));
  return { secrets: chosen.map((choice) => choice.secret), problems };
}
