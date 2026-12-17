/**
 * Bounded wait for copy releases (decision 057). Nothing public reports a release, and the
 * databases can be read only while their owners are stopped, so each round stops the backend
 * and the agent, reads offline, and starts them again until every release is cleaned.
 */
import type { Fixture } from '../compose/fixture.js';
import { copyReleaseFacts } from './offline.js';
import type { BackendReleaseRows } from './offline.js';
import { allReleased } from './values.js';
import type { CopyReleaseFact } from './values.js';

export interface SettleOptions {
  /** Rounds after the first read; each waits `intervalMs` with the services running. */
  readonly rounds: number;
  readonly intervalMs: number;
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Leaves the backend and agent stopped and returns the last facts read, released or not. */
export async function settleReleases(
  f: Fixture,
  installation: string,
  attempts: readonly string[],
  options: SettleOptions = { rounds: 4, intervalMs: 20000 },
  backendRows?: BackendReleaseRows,
): Promise<{ facts: CopyReleaseFact[]; reads: number }> {
  f.compose('stop', 'backend', 'agent');
  let facts = copyReleaseFacts(f, installation, attempts, backendRows);
  let reads = 1;
  while (!allReleased(facts) && reads <= options.rounds) {
    f.compose('start', 'agent', 'backend');
    await sleep(options.intervalMs);
    f.compose('stop', 'backend', 'agent');
    facts = copyReleaseFacts(f, installation, attempts, backendRows);
    reads++;
  }
  return { facts, reads };
}
