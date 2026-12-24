/** Decision 088: what the backend sends an agent of one attempt's stored secrets. */
export const SECRET_NAMES_LIMIT = 64;
export const SECRET_TRANSFER_VALUE_BYTES = 16_384;
/** Every value at its longest, with every character escaped. */
export const SECRET_TRANSFER_BYTES = SECRET_NAMES_LIMIT * SECRET_TRANSFER_VALUE_BYTES * 6 + 65_536;

export interface RunSecretsBody {
  readonly secrets: readonly { readonly name: string; readonly value: string }[];
  /** Names that can no longer be given. */
  readonly missing: readonly string[];
}
const NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const object = (value: unknown, keys: number): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys;
function refuse(): never {
  // Fixed words: what was wrong may hold a value.
  throw new Error('Invalid run secrets');
}
const list = (value: unknown): unknown[] =>
  Array.isArray(value) && value.length <= SECRET_NAMES_LIMIT ? (value as unknown[]) : refuse();
const name = (value: unknown): string => (typeof value === 'string' && NAME.test(value) ? value : refuse());
function secret(value: unknown): { name: string; value: string } {
  if (!object(value, 2) || typeof value.value !== 'string') refuse();
  const bytes = new TextEncoder().encode(value.value).length;
  if (!bytes || bytes > SECRET_TRANSFER_VALUE_BYTES) refuse();
  return { name: name(value.name), value: value.value };
}
export function runSecrets(body: unknown): RunSecretsBody {
  if (!object(body, 2)) refuse();
  const secrets = list(body.secrets).map(secret);
  const missing = list(body.missing).map(name);
  const names = [...secrets.map((item) => item.name), ...missing];
  if (new Set(names).size !== names.length) refuse();
  return { secrets, missing };
}
export const secretsBody = (body: RunSecretsBody): string => JSON.stringify(runSecrets(body));
