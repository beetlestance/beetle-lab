import type {
  SqlChanges,
  SqlConnection,
  SqlInputValue,
  SqlOutputValue,
  SqlRow,
  SqlStatement,
  SqliteFunction,
  SqliteFunctionOptions,
} from '../sqlite/connection.js';
import { guardRowKey } from '../sqlite/guard-state/index.js';
import type { GuardName, GuardState } from '../sqlite/guard-state/index.js';
import { BridgeError, SyncBridge } from './bridge.js';
import { StorageError } from '../sqlite/protocol.js';
import type { BridgeOptions, BridgeResult } from './bridge.js';
import { setGuardFrameSql } from './dialect.js';

const GUARD_FLAG = /^[a-z_]+(:[a-z_]+)*$/;
import { postgresError, reportStatementFailure } from './sqlstate.js';
import { TranslationCache, bind } from './translate.js';
import type { Translated } from './translate.js';

/**
 * `SqlConnection` over the bridge (plan P5): the metadata adapter's modules run unchanged, their
 * SQLite statements translated per call (`translate.ts`). It tracks the transaction itself, since
 * `isTransaction` must answer without a round trip, and it carries the guard flags as
 * transaction-local settings (`SET LOCAL beetle.<guard>`), which the baseline's triggers read.
 */
export interface StatementTiming {
  /** Called after each round trip with its duration; diagnostics only. */
  (ms: number): void;
}

function value(raw: unknown): SqlOutputValue {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' || typeof raw === 'bigint' || typeof raw === 'string') return raw;
  if (raw instanceof Uint8Array) return new Uint8Array(raw);
  throw new Error('Unsupported Postgres column value');
}

function row(raw: Record<string, unknown>): SqlRow {
  const out: SqlRow = {};
  for (const [key, column] of Object.entries(raw)) out[key] = value(column);
  return out;
}

export class PostgresConnection implements SqlConnection {
  /** Read by the adapter's write sites that differ by dialect (the history grams). */
  readonly dialect = 'postgres';
  private readonly cache = new TranslationCache();
  private readonly bridge: SyncBridge;
  private transactionOpen = false;
  private readonly flags = new Map<GuardName, { flag: string; row: string | null }>();
  private readonly registered = new Set<string>();

  constructor(
    options: BridgeOptions,
    private readonly timing: StatementTiming = () => undefined,
  ) {
    try {
      this.bridge = new SyncBridge(options);
    } catch (error) {
      throw postgresError(error);
    }
  }

  get isTransaction(): boolean {
    return this.transactionOpen;
  }

  prepare(sql: string): SqlStatement {
    const translated = this.translated(sql);
    const run = (values: readonly unknown[]) => this.run(translated, values);
    return {
      run: (...values: SqlInputValue[]): SqlChanges => ({ changes: run(values).rowCount, lastInsertRowid: 0 }),
      get: (...values: unknown[]) => {
        const rows = run(values).rows;
        return rows.length ? row(rows[0]!) : undefined;
      },
      all: (...values: SqlInputValue[]) => run(values).rows.map(row),
    };
  }

  exec(sql: string): void {
    const translated = this.translated(sql);
    if (translated.constant) return;
    this.round(() => this.bridge.exec(translated.text, !this.transactionOpen), translated.text);
    this.track(translated);
  }

  /**
   * Postgres text as written, past the translator (plan P6): setup's baseline script, catalog
   * reads and the store move's copy. Transactions still open and end through `exec`.
   */
  execNative(sql: string): void {
    this.round(() => this.bridge.exec(sql, !this.transactionOpen));
  }

  /** One native statement with `$n` parameters (numbers, bigints and text); rows as `prepare` reads them. */
  queryNative(sql: string, values: readonly (string | number | bigint | null)[] = []): SqlRow[] {
    return this.round(() => this.bridge.query(sql, values, !this.transactionOpen)).rows.map(row);
  }

  close(): void {
    void this.bridge.close().catch(() => undefined);
  }

  /** Ends the session and waits for the helper thread to stop. */
  closed(): Promise<number> {
    return this.bridge.close();
  }

  /**
   * SQLite registers JavaScript callbacks for its triggers; the Postgres baseline has none, so a
   * registration is recorded and never called. The guard modules still register to mark the
   * connection ready, and their pre-write checks run the same on both dialects.
   */
  function(name: string, ...body: [SqliteFunctionOptions, SqliteFunction] | [SqliteFunction]): void {
    if (typeof body.at(-1) !== 'function') throw new Error('Function body required');
    this.registered.add(name);
  }

  /** P3's guard flags as transaction-local settings; `guard-state` asks the connection for these. */
  readonly guardState: GuardState = {
    flag: (guard) => this.flags.get(guard)?.flag ?? null,
    row: (guard) => this.flags.get(guard)?.row ?? null,
    raise: (guard, flag, row) => {
      if (this.flags.has(guard)) throw new Error('Guard frame already open');
      this.setGuard(guard, flag, row ? guardRowKey(row) : null);
    },
    step: (guard, flag, row) => {
      const frame = this.flags.get(guard);
      if (!frame) throw new Error('Guard frame not open');
      this.setGuard(guard, flag, row ? guardRowKey(row) : frame.row);
    },
    clear: (guard) => {
      if (!this.flags.has(guard)) return;
      this.flags.delete(guard);
      // A cleared guard after the transaction ended is already clear on the server.
      if (this.transactionOpen && this.bridge.open) this.setting(guard, '', null);
    },
  };

  private setGuard(guard: GuardName, flag: string, row: string | null): void {
    if (!this.transactionOpen) throw new Error('Guard frame outside a transaction');
    if (!GUARD_FLAG.test(flag) || flag.length > 64) throw new Error('Invalid guard flag');
    this.setting(guard, flag, row);
    this.flags.set(guard, { flag, row });
  }

  private setting(guard: GuardName, flag: string, row: string | null): void {
    this.round(() => this.bridge.query(setGuardFrameSql(guard), [flag, row ?? ''], false));
  }

  private translated(sql: string): Translated {
    try {
      return this.cache.get(sql);
    } catch (error) {
      // A statement the translator refuses is a defect in that operation, not a lost store.
      reportStatementFailure('untranslatable', sql);
      throw new StorageError('internal', [], { cause: error });
    }
  }

  private run(translated: Translated, values: readonly unknown[]): BridgeResult {
    if (translated.constant) return { rows: [translated.constant], rowCount: 0 };
    const statement = bind(translated, values);
    const result = this.round(
      () => this.bridge.query(statement.text, statement.values, !this.transactionOpen),
      statement.text,
    );
    this.track(translated);
    return result;
  }

  private round<T>(work: () => T, statement?: string): T {
    const start = performance.now();
    try {
      return work();
    } catch (error) {
      const failure = postgresError(error);
      if (statement !== undefined && failure instanceof StorageError && failure.code === 'internal')
        reportStatementFailure(
          error instanceof BridgeError && error.failure.reason === 'sql' ? (error.failure.sqlstate ?? 'sql') : 'sql',
          statement,
        );
      throw failure;
    } finally {
      this.timing(performance.now() - start);
    }
  }

  private track(translated: Translated): void {
    if (translated.transaction === 'begin') this.transactionOpen = true;
    if (translated.transaction === 'end') {
      this.transactionOpen = false;
      this.flags.clear();
    }
  }
}
