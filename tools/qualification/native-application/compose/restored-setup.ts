/**
 * The restored release's own setup after the candidate rolled back to it. That release reads the
 * upgrade and origin directories with its exact field lists, so a receipt the candidate left in
 * a newer format would stop it with `recovery_required` (CHANGELOG 2.3.0). Here it must find no
 * open upgrade, prepare `unchanged` and change the origin away and back, leaving the installation
 * as the candidate's next prepare expects it. A release before 2.3.0 reports `none` after the
 * rollback; 2.3.0 and later read the archived receipt through the host record and report that
 * same operation `rolled_back` (#76).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export interface SetupReply {
  readonly status: string;
  readonly operationId?: string;
  readonly restore?: string;
}
/** A Compose invocation with its own time bound, as `composeWithin` in process.ts. */
export type ComposeWithin = (timeout: number, ...command: string[]) => string;

/** The last JSON line a `setup` run prints: its bounded result. */
export function setupReply(output: string): SetupReply {
  const line = output
    .split('\n')
    .filter((row) => row.startsWith('{'))
    .at(-1);
  assert(line, 'setup printed no result');
  return JSON.parse(line) as SetupReply;
}

/**
 * The fixed refusal code a failed `setup` printed first on stderr (`candidate_unhealthy`,
 * `upgrade_blocked release_not_supported`), or null. Only a line of codes is returned: setup's
 * hints, stdout and Compose's own output stay in the private diagnostics file.
 */
export function setupRefusal(error: unknown): string | null {
  const stderr = (error as { cause?: { stderr?: unknown } } | null)?.cause?.stderr;
  const lines = String(stderr ?? '').split('\n');
  return lines.find((line) => /^[a-z][a-z_]{2,63}( [a-z][a-z_,]{2,255})?$/.test(line)) ?? null;
}

/** `docker compose run --rm --no-deps [options] setup …`; prepare may take 600 s (backup and health check). */
export function runSetup(within: ComposeWithin, options: readonly string[], ...command: string[]): SetupReply {
  try {
    return setupReply(within(600_000, 'run', '--rm', '--no-deps', ...options, 'setup', ...command));
  } catch (error) {
    const refusal = setupRefusal(error);
    if (refusal === null) throw error;
    throw Error(`setup ${command.join(' ')} refused: ${refusal}`, { cause: error });
  }
}

/**
 * Runs the restored release's `setup upgrade status`, `setup upgrade` and a `setup origin` round
 * trip (`origin` to another loopback name of the same port and back) with services stopped.
 * BEETLE_ORIGIN reaches setup as BEETLE_COMPOSE_ORIGIN, so the run sets that directly.
 */
export function restoredSetup(within: ComposeWithin, origin: string, rolledBack: string) {
  const status = runSetup(within, [], 'upgrade', 'status');
  const settled = status.status === 'none' || (status.status === 'rolled_back' && status.operationId === rolledBack);
  assert(settled, `the restored release found an upgrade receipt: ${status.status}`);
  const prepared = runSetup(within, [], 'upgrade');
  assert.equal(prepared.status, 'unchanged');
  const other = `http://localhost:${new URL(origin).port}`;
  const change = (from: string, to: string) =>
    runSetup(within, ['-e', `BEETLE_COMPOSE_ORIGIN=${to}`], 'origin', '--from', from, '--operation-id', randomUUID());
  const away = change(origin, other);
  assert.equal(away.status, 'changed');
  const back = change(other, origin);
  assert.equal(back.status, 'changed');
  return { upgradeStatus: status.status, upgrade: prepared.status, origin: [away.status, back.status] };
}
