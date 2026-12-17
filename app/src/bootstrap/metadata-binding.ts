/**
 * Decision 044 for the metadata store: `BEETLE_DATABASE_URL` says where a PostgreSQL 19 database
 * is; the selector's `stores.metadata` records which one the installation was bound to (host,
 * port, database and the installation ID). Only non-secret parts are parsed or recorded here; the
 * password comes from `BEETLE_DATABASE_PASSWORD_FILE` (or the URL) and the CA bundle from
 * `BEETLE_DATABASE_CA_FILE`, read as private files by `metadata-store.ts`.
 *
 * Plan open question 1: setting the URL on an installation whose metadata is in SQLite refuses
 * `binding_changed` (`not_moved`) until `setup store move metadata` runs (P6); it never switches
 * silently and never falls back to an empty database.
 */
export const DATABASE_ENVIRONMENT = Object.freeze({
  url: 'BEETLE_DATABASE_URL',
  passwordFile: 'BEETLE_DATABASE_PASSWORD_FILE',
  caFile: 'BEETLE_DATABASE_CA_FILE',
});
const DATABASE_NAMES: readonly string[] = Object.values(DATABASE_ENVIRONMENT);
const SSL_MODES = ['disable', 'require', 'verify-ca', 'verify-full'] as const;
export type MetadataSslMode = (typeof SSL_MODES)[number];

/** The redacted settings the environment selects; no secret is ever part of them. */
export interface MetadataStoreSettings {
  readonly kind: 'postgres';
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  /** `verify-full` unless the URL's `sslmode` says otherwise (decision 044). */
  readonly sslMode: MetadataSslMode;
  /** True when the URL itself carries a password (a password file is the recommended form). */
  readonly urlPassword: boolean;
  readonly passwordFile: string | null;
  readonly caFile: string | null;
}
/**
 * The recorded metadata binding: where, and the installation its marker row names. `schema`
 * (plan P7) is the schema an upgrade copied the metadata into, `beetle_<operation>`; absent, the
 * session's default schema holds it, as fresh setup and a store move create it.
 */
export interface MetadataStoreBinding {
  readonly kind: 'postgres';
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly installationId: string;
  readonly schema?: string;
}
/** An upgrade's copy of the metadata schema: `beetle_` and the operation ID's 32 hex digits. */
export const UPGRADE_SCHEMA_PATTERN = /^beetle_[0-9a-f]{32}$/u;
export function upgradeSchemaName(operationId: string): string {
  const name = `beetle_${operationId.replaceAll('-', '')}`;
  if (!UPGRADE_SCHEMA_PATTERN.test(name)) throw new Error('Invalid upgrade operation ID');
  return name;
}
export type MetadataBindingReason = 'invalid' | 'not_moved' | 'changed';
export class MetadataBindingError extends Error {
  readonly code: 'configuration' | 'binding_changed';
  constructor(readonly reason: MetadataBindingReason) {
    super('Metadata store binding refused');
    this.name = 'MetadataBindingError';
    this.code = reason === 'invalid' ? 'configuration' : 'binding_changed';
  }
}
/** Fixed operator text per refusal; it never repeats a configured value. */
export const metadataBindingHints: Readonly<Record<MetadataBindingReason, string>> = Object.freeze({
  invalid:
    'BEETLE_DATABASE_URL is malformed: it must be postgres://user@host[:port]/database with at most an sslmode (disable, require, verify-ca, verify-full); BEETLE_DATABASE_PASSWORD_FILE and BEETLE_DATABASE_CA_FILE must be absolute paths, and unknown BEETLE_DATABASE_* names are refused.\n',
  not_moved:
    'BEETLE_DATABASE_URL names a PostgreSQL database, but this installation keeps its metadata in SQLite. Setting the environment does not move it: remove BEETLE_DATABASE_URL, or move the metadata first with `setup store move metadata --to external`.\n',
  changed:
    'BEETLE_DATABASE_URL differs from the database this installation recorded, or it was removed. Restore the recorded database; to bring the metadata back to SQLite, run `setup store move metadata --to local` with it, then remove it.\n',
});

function invalidUnless(condition: unknown): asserts condition {
  if (!condition) throw new MetadataBindingError('invalid');
}
const validHost = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 253 &&
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$|^\[[0-9A-Fa-f:.]+\]$/u.test(
    value,
  );
const validName = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_$-]{0,62}$/u.test(value);
const validPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 65535;
const absolute = (value: string | undefined): boolean =>
  value === undefined || (value.length <= 4096 && value.startsWith('/') && !value.includes('\u0000'));

function setting(environment: object, name: string): string | undefined {
  const value: unknown = Object.hasOwn(environment, name) ? (environment as Record<string, unknown>)[name] : undefined;
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function parsedUrl(text: string): URL {
  invalidUnless(text.length <= 2048);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new MetadataBindingError('invalid');
  }
  invalidUnless(url.protocol === 'postgres:' || url.protocol === 'postgresql:');
  invalidUnless(!url.hash && [...url.searchParams.keys()].every((key) => key === 'sslmode'));
  invalidUnless(url.searchParams.getAll('sslmode').length <= 1);
  return url;
}

/** The BEETLE_DATABASE_* names set in `environment`; an unknown one is refused. */
function databaseNames(environment: object): string[] {
  const names = Object.keys(environment).filter(
    (name) => name.startsWith('BEETLE_DATABASE_') && setting(environment, name) !== undefined,
  );
  invalidUnless(names.every((name) => DATABASE_NAMES.includes(name)));
  return names;
}

/** Connection fields of the URL, checked. */
function urlTarget(url: URL): { host: string; port: number; database: string; user: string; sslMode: MetadataSslMode } {
  const user = decodeURIComponent(url.username);
  const database = decodeURIComponent(url.pathname.slice(1));
  const port = url.port === '' ? 5432 : Number(url.port);
  const sslMode = url.searchParams.get('sslmode') ?? 'verify-full';
  invalidUnless(validHost(url.hostname) && validPort(port) && validName(user) && validName(database));
  invalidUnless((SSL_MODES as readonly string[]).includes(sslMode));
  return { host: url.hostname, port, database, user, sslMode: sslMode as MetadataSslMode };
}

/** The metadata store the environment selects, redacted, or null when no BEETLE_DATABASE_* is set. */
export function metadataStoreSettings(environment: object): MetadataStoreSettings | null {
  if (databaseNames(environment).length === 0) return null;
  const text = setting(environment, DATABASE_ENVIRONMENT.url);
  invalidUnless(text !== undefined);
  const url = parsedUrl(text);
  const passwordFile = setting(environment, DATABASE_ENVIRONMENT.passwordFile);
  const caFile = setting(environment, DATABASE_ENVIRONMENT.caFile);
  invalidUnless(absolute(passwordFile) && absolute(caFile));
  // One password source: the file, or the URL, never both.
  invalidUnless(!(passwordFile !== undefined && url.password !== ''));
  return Object.freeze({
    kind: 'postgres',
    ...urlTarget(url),
    urlPassword: url.password !== '',
    passwordFile: passwordFile ?? null,
    caFile: caFile ?? null,
  });
}

/** The password embedded in the URL, for the composition root only; never recorded or logged. */
export function urlPassword(environment: object): string | undefined {
  const text = setting(environment, DATABASE_ENVIRONMENT.url);
  if (text === undefined) return undefined;
  const password = parsedUrl(text).password;
  return password === '' ? undefined : decodeURIComponent(password);
}

const BINDING_KEYS = ['kind', 'host', 'port', 'database', 'installationId'];
function exactRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const keys = Object.hasOwn(record, 'schema') ? [...BINDING_KEYS, 'schema'] : BINDING_KEYS;
  const exact = Object.keys(record).length === keys.length && keys.every((key) => Object.hasOwn(record, key));
  const schema = record.schema;
  return exact && (schema === undefined || (typeof schema === 'string' && UPGRADE_SCHEMA_PATTERN.test(schema)))
    ? record
    : undefined;
}
/** The selector's recorded `stores.metadata`, strictly; throws a plain error on anything else. */
export function captureMetadataBinding(value: unknown, installationId: string): MetadataStoreBinding {
  const record = exactRecord(value);
  const valid =
    record?.kind === 'postgres' &&
    validHost(record.host) &&
    validPort(record.port) &&
    validName(record.database) &&
    record.installationId === installationId;
  if (!valid) throw new Error('Invalid metadata store binding');
  return Object.freeze({ ...(record as unknown as MetadataStoreBinding) });
}

/** The binding fresh setup records for these settings (P6 writes it with the marker row). */
export function metadataStoreBinding(settings: MetadataStoreSettings, installationId: string): MetadataStoreBinding {
  return captureMetadataBinding(
    { kind: 'postgres', host: settings.host, port: settings.port, database: settings.database, installationId },
    installationId,
  );
}

/**
 * Every start compares the environment with the recorded binding. Neither: SQLite. Both, same
 * host, port and database: Postgres. Anything else refuses with `binding_changed`.
 */
export function compareMetadataBinding(
  settings: MetadataStoreSettings | null,
  recorded: MetadataStoreBinding | undefined,
): MetadataStoreBinding | undefined {
  if (!recorded) {
    if (settings) throw new MetadataBindingError('not_moved');
    return undefined;
  }
  const same =
    settings !== null &&
    settings.host.toLowerCase() === recorded.host.toLowerCase() &&
    settings.port === recorded.port &&
    settings.database === recorded.database;
  if (!same) throw new MetadataBindingError('changed');
  return recorded;
}
