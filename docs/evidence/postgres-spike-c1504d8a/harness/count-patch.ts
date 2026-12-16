// SPIKE-ONLY (Postgres P1, docs/evidence/postgres-spike-c1504d8a). Never imported by production code.
// Counts every SQLite statement execution (one network round trip each under Postgres) per worker
// operation and appends one JSON line per reply to $SPIKE_COUNT_FILE.
import { appendFileSync } from 'node:fs';
import { parentPort } from 'node:worker_threads';
import { DatabaseSync, StatementSync } from 'node:sqlite';

const file = process.env.SPIKE_COUNT_FILE;
const suite = process.env.SPIKE_COUNT_SUITE ?? '';
interface Frame { op: string; stmts: number; execs: number; rows: number; fnCalls: number; start: number; sql: Map<string, number> }
const fresh = (op: string): Frame => ({ op, stmts: 0, execs: 0, rows: 0, fnCalls: 0, start: performance.now(), sql: new Map() });
let frame = fresh('startup');
const sqlOf = new WeakMap<object, string>();
const key = (sql: string) => sql.replace(/\s+/g, ' ').trim().slice(0, 90);
function note(sql: string): void {
  frame.stmts++;
  const k = key(sql);
  frame.sql.set(k, (frame.sql.get(k) ?? 0) + 1);
}
const proto = StatementSync.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
for (const method of ['run', 'get', 'all', 'iterate'] as const) {
  const original = proto[method]!;
  proto[method] = function (this: object, ...args: unknown[]) {
    note(sqlOf.get(this) ?? (this as { sourceSQL?: string }).sourceSQL ?? '?');
    const result = original.apply(this, args);
    if (method === 'all' && Array.isArray(result)) frame.rows += result.length;
    else if (method === 'get' && result !== undefined) frame.rows += 1;
    return result;
  };
}
const dbProto = DatabaseSync.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
const prepare = dbProto.prepare!;
dbProto.prepare = function (this: object, sql: unknown, ...rest: unknown[]) {
  const statement = prepare.call(this, sql, ...rest) as object;
  sqlOf.set(statement, String(sql));
  return statement;
};
const exec = dbProto.exec!;
dbProto.exec = function (this: object, sql: unknown) {
  frame.execs++;
  note(String(sql));
  return exec.call(this, sql);
};
const fn = dbProto.function!;
dbProto.function = function (this: object, name: unknown, ...rest: unknown[]) {
  const last = rest.length - 1;
  const callback = rest[last] as (...a: unknown[]) => unknown;
  const wrapped = function (this: unknown, ...a: unknown[]) { frame.fnCalls++; return callback.apply(this, a); };
  // node:sqlite derives the SQL arity from the callback's length.
  Object.defineProperty(wrapped, 'length', { value: callback.length });
  rest[last] = wrapped;
  return fn.call(this, name, ...rest);
};
function label(message: unknown): string {
  const m = message as { kind?: unknown; command?: { kind?: unknown }; operation?: { kind?: unknown } };
  const inner = m.command?.kind ?? m.operation?.kind;
  return `${String(m.kind)}${typeof inner === 'string' ? `:${inner}` : ''}`;
}
function flush(ok: unknown): void {
  if (!file) return;
  const top = [...frame.sql.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const record = { suite, op: frame.op, ok, stmts: frame.stmts, execs: frame.execs, rows: frame.rows,
    fnCalls: frame.fnCalls, ms: +(performance.now() - frame.start).toFixed(3), top };
  appendFileSync(file, `${JSON.stringify(record)}\n`);
}
const port = parentPort!;
port.on('message', (message: unknown) => { frame = fresh(label(message)); });
const post = port.postMessage.bind(port);
port.postMessage = ((reply: { kind?: string; ok?: boolean }, ...rest: unknown[]) => {
  if (reply?.kind === 'result') flush(reply.ok);
  else if (reply?.kind === 'ready' || reply?.kind === 'startup_error') flush(reply.kind === 'ready');
  return (post as (...a: unknown[]) => void)(reply, ...rest);
}) as typeof port.postMessage;
