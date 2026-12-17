/**
 * The part of `pg` 8.x (decision 044) the helper thread uses. The package ships no types and
 * `@types/pg` is not a dependency, so this declares only what `helper-session.ts` calls.
 */
declare module 'pg' {
  interface TypeParsers {
    getTypeParser(oid: number, format?: string): (text: string) => unknown;
  }
  export interface ClientConfig {
    host?: string;
    port?: number;
    database?: string;
    user?: string;
    password?: string;
    ssl?: false | { rejectUnauthorized?: boolean; ca?: string; checkServerIdentity?: () => undefined };
    application_name?: string;
    /** Startup `options` (`-c name=value`), here only `search_path`. */
    options?: string;
    statement_timeout?: number;
    lock_timeout?: number;
    idle_in_transaction_session_timeout?: number;
    connectionTimeoutMillis?: number;
    keepAlive?: boolean;
    types?: TypeParsers;
  }
  export interface QueryResult {
    rows: unknown[];
    rowCount: number | null;
  }
  export class Client {
    constructor(config: ClientConfig);
    connect(): Promise<void>;
    query(text: string, values?: readonly unknown[]): Promise<QueryResult>;
    query(config: { text: string; values?: readonly unknown[] }): Promise<QueryResult>;
    end(): Promise<void>;
    on(event: 'error', listener: (error: Error) => void): this;
    on(event: 'end', listener: () => void): this;
  }
  const pg: { Client: typeof Client; types: TypeParsers };
  export default pg;
}
