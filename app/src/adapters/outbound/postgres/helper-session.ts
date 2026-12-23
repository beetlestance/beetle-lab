import pg from 'pg';
import type { Client, ClientConfig } from 'pg';
import type { HelperFailure, PostgresConnectionSettings } from './bridge-protocol.js';

/**
 * The helper thread's one `pg` client: connect, configure the session, take the installation's
 * session advisory lock, and the idle reconnect rule (decision 044: an idle drop reconnects once
 * if the lock comes back). A drop inside a transaction, or mid-statement, is never retried: the
 * caller fails the worker, as SQLite's worker fails on a lost file.
 */
const INT8 = 20;
const NUMERIC = 1700;
const BOOL = 16;
const BYTEA = 17;
const JSON_OID = 114;
const TEXT_TYPES = new Set([3802, 1082, 1114, 1184, 1083, 1266, 1186]);

/** A `json` value as SQLite's `json_extract` returns it: a scalar as itself (booleans 0/1), a container as minified text. */
function sqliteJson(text: string): unknown {
  const value: unknown = globalThis.JSON.parse(text);
  if (value === null || typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return /^-?\d+$/.test(text.trim()) ? integer(text.trim()) : value;
  return globalThis.JSON.stringify(value);
}

function integer(text: string): number | bigint {
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : BigInt(text);
}

/** Values as `node:sqlite` returns them: integers as numbers, booleans as 0/1, JSON and times as text. */
function parser(oid: number, format?: string): (text: string) => unknown {
  if (format === 'binary') return (value) => value;
  if (oid === INT8) return integer;
  if (oid === NUMERIC) return (text) => (/^-?\d+$/.test(text) ? integer(text) : Number(text));
  if (oid === BOOL) return (text) => (text === 't' ? 1 : 0);
  if (oid === JSON_OID) return sqliteJson;
  if (oid === BYTEA) return pg.types.getTypeParser(BYTEA, 'text');
  if (TEXT_TYPES.has(oid)) return (text) => text;
  return pg.types.getTypeParser(oid, 'text');
}

function clientConfig(settings: PostgresConnectionSettings): ClientConfig {
  const ssl =
    settings.sslMode === 'disable'
      ? false
      : {
          rejectUnauthorized: settings.sslMode !== 'require',
          ...(settings.ca === undefined ? {} : { ca: settings.ca }),
          // verify-ca checks the chain but not the host name, as libpq does.
          ...(settings.sslMode === 'verify-ca' ? { checkServerIdentity: () => undefined } : {}),
        };
  return {
    host: settings.host,
    port: settings.port,
    database: settings.database,
    user: settings.user,
    ...(settings.password === undefined ? {} : { password: settings.password }),
    ssl,
    application_name: settings.applicationName,
    ...(settings.schema === undefined ? {} : { options: `-c search_path=${searchPath(settings.schema)}` }),
    statement_timeout: settings.statementTimeoutMs,
    lock_timeout: settings.statementTimeoutMs,
    idle_in_transaction_session_timeout: settings.idleInTransactionTimeoutMs,
    connectionTimeoutMillis: settings.connectTimeoutMs,
    keepAlive: true,
    types: { getTypeParser: parser as never },
  };
}

/** Only an upgrade's schema name reaches the startup options; anything else is a protocol fault. */
function searchPath(schema: string): string {
  if (!/^beetle_[0-9a-f]{32}$/.test(schema)) throw new HelperFailureError({ reason: 'protocol' });
  return schema;
}

export class HelperFailureError extends Error {
  constructor(readonly failure: HelperFailure) {
    super(`Postgres helper ${failure.reason}`);
    this.name = 'HelperFailureError';
  }
}

function sqlstate(error: unknown): string | undefined {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
}

/** A server error keeps its SQLSTATE; anything else (socket, TLS, timeout) is a connection failure. */
export function failureOf(error: unknown): HelperFailure {
  if (error instanceof HelperFailureError) return error.failure;
  const state = sqlstate(error);
  const message = error instanceof Error ? error.message : undefined;
  return state
    ? { reason: 'sql', sqlstate: state, ...(message === undefined ? {} : { message }) }
    : { reason: 'connection' };
}

export class HelperSession {
  private client: Client | undefined;
  private dropped = false;

  constructor(private readonly settings: PostgresConnectionSettings) {}

  /** Connects and takes the lock; `owned` when another backend holds it. */
  async open(): Promise<void> {
    const client = new pg.Client(clientConfig(this.settings));
    client.on('error', () => this.drop(client));
    client.on('end', () => this.drop(client));
    await client.connect();
    try {
      const locked = await client.query({
        text: 'SELECT pg_try_advisory_lock($1::bigint) AS locked',
        values: [this.settings.lockKey],
      });
      if ((locked.rows[0] as { locked?: unknown } | undefined)?.locked !== 1)
        throw new HelperFailureError({ reason: 'owned' });
    } catch (error) {
      await client.end().catch(() => undefined);
      throw error;
    }
    this.client = client;
    this.dropped = false;
  }

  private drop(client: Client): void {
    if (this.client === client) this.dropped = true;
  }

  /** The live client, after one reconnect if the session dropped while idle. */
  private async live(idle: boolean): Promise<Client> {
    if (this.client && !this.dropped) return this.client;
    if (!idle) throw new HelperFailureError({ reason: 'connection' });
    await this.client?.end().catch(() => undefined);
    this.client = undefined;
    try {
      await this.open();
    } catch (error) {
      const failure = failureOf(error);
      throw new HelperFailureError(failure.reason === 'owned' ? { reason: 'reconnect_refused' } : failure);
    }
    return this.client!;
  }

  async query(text: string, values: readonly unknown[], idle: boolean) {
    const client = await this.live(idle);
    const result = await client.query({ text, values: values.map(bound) });
    return { rows: result.rows as Record<string, unknown>[], rowCount: result.rowCount ?? 0 };
  }

  /** A parameterless script through the simple query protocol (several statements allowed). */
  async exec(text: string, idle: boolean) {
    const client = await this.live(idle);
    await client.query(text);
    return { rows: [], rowCount: 0 };
  }

  async close(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    // Ending the session releases the advisory lock with it.
    await client?.end();
  }
}

/** Structured clone turns a Buffer into a Uint8Array; `pg` sends bytea from a Buffer. */
function bound(value: unknown): unknown {
  return value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : value;
}
