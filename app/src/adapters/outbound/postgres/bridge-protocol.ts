/**
 * The messages between the synchronous metadata worker (the caller) and the helper thread that
 * owns the async `pg` client (decision 044's `Atomics.wait` bridge). One request is in flight at
 * a time. The helper posts its reply on the port, then sets `SIGNAL` and notifies; the caller,
 * blocked in `Atomics.wait`, takes the reply with `receiveMessageOnPort`. `HEARTBEAT` advances
 * while the helper's event loop runs, so the caller can tell a slow answer from a dead thread.
 */
export const SIGNAL = 0;
export const HEARTBEAT = 1;
export const HEARTBEAT_INTERVAL_MS = 50;

/** TLS as libpq's `sslmode` names it; `verify-full` is the default (decision 044). */
export type SslMode = 'disable' | 'require' | 'verify-ca' | 'verify-full';

/** Everything the helper needs to connect; built by the composition root, never logged. */
export interface PostgresConnectionSettings {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  /**
   * Plan P7: the schema an upgrade copied the metadata into (`beetle_<operation>`), set as the
   * session's `search_path` when it connects; absent keeps the role's default.
   */
  readonly schema?: string;
  readonly user: string;
  /** From `BEETLE_DATABASE_PASSWORD_FILE` or the URL; absent for trust or certificate auth. */
  readonly password?: string;
  readonly sslMode: SslMode;
  /** PEM text of the CA bundle, read from a private file; absent uses the system roots. */
  readonly ca?: string;
  readonly applicationName: string;
  /** Per statement, below the progress watchdog (decisions 044 and 085). */
  readonly statementTimeoutMs: number;
  /** How long the server keeps a session idle inside a transaction, and so its locks, for a lost host. */
  readonly idleInTransactionTimeoutMs: number;
  readonly connectTimeoutMs: number;
  /** The session advisory lock key: one owner per installation. */
  readonly lockKey: string;
}

export type HelperRequest =
  | {
      readonly kind: 'query';
      readonly seq: number;
      readonly text: string;
      readonly values: readonly unknown[];
      /** No transaction is open, so an idle drop may reconnect once before running it. */
      readonly idle: boolean;
    }
  | { readonly kind: 'exec'; readonly seq: number; readonly text: string; readonly idle: boolean }
  | { readonly kind: 'close'; readonly seq: number };

/** Why a request failed: a SQLSTATE from the server, or a fixed bridge reason. */
export type HelperFailureReason = 'sql' | 'connection' | 'owned' | 'reconnect_refused' | 'protocol' | 'heap_limit';

/**
 * Headroom over the old-generation cap that the helper's whole heap limit may show (the young
 * generation and V8's own reserve: 32 MiB old and 4 MiB young report 38 MiB). A process-wide
 * `--max-old-space-size` or `--max-semi-space-size` (NODE_OPTIONS) overrides a worker's
 * `resourceLimits`; the helper then refuses to start with `heap_limit` instead of running uncapped.
 */
export const HELPER_HEAP_HEADROOM_MB = 8;

export interface HelperFailure {
  readonly reason: HelperFailureReason;
  readonly sqlstate?: string;
  /** The server's message (a trigger's refusal text); kept in process, never logged or replied. */
  readonly message?: string;
}

export type HelperReply =
  | { readonly seq: number; readonly ok: true; readonly rows: Record<string, unknown>[]; readonly rowCount: number }
  | { readonly seq: number; readonly ok: false; readonly failure: HelperFailure };

/** seq 0 is the helper's startup answer: connected, configured and holding the lock. */
export const STARTUP_SEQ = 0;
