/**
 * Pure acceptance for copy release (decision 057), shared by repeated-memory, stopped-runs and
 * the upgrade pass. Facts come from offline.ts after the owning services stopped.
 */
import assert from 'node:assert/strict';

export interface CopyReleaseFact {
  readonly attemptId: string;
  /** False when the backend has no `output_copy_releases` table (a release before 057). */
  readonly releaseTable: boolean;
  readonly releaseStates: readonly string[];
  readonly backendTombstones: number;
  readonly cleanupReceipts: number;
  readonly holds: number;
  readonly agentTombstones: number;
}

export interface QueueSample {
  readonly waiting: string;
  readonly capacityBlockReason: string | null;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** Bounded, closed capture of one offline row; anything else fails the profile. */
export function copyReleaseFact(input: unknown): CopyReleaseFact {
  assert(input !== null && typeof input === 'object' && !Array.isArray(input));
  const row = input as Record<string, unknown>;
  const keys = ['agentTombstones', 'attemptId', 'backendTombstones', 'cleanupReceipts', 'holds', 'releaseStates'];
  assert.deepEqual(Object.keys(row).sort(), [...keys, 'releaseTable'].sort());
  assert(typeof row.attemptId === 'string' && uuid.test(row.attemptId));
  assert(typeof row.releaseTable === 'boolean');
  assert(Array.isArray(row.releaseStates) && row.releaseStates.length <= 1);
  assert(row.releaseStates.every((state) => state === 'pending' || state === 'cleaned'));
  for (const key of ['backendTombstones', 'cleanupReceipts', 'holds', 'agentTombstones']) assert(count(row[key]));
  return Object.freeze({
    attemptId: row.attemptId,
    releaseTable: row.releaseTable,
    releaseStates: Object.freeze([...(row.releaseStates as string[])]),
    backendTombstones: row.backendTombstones as number,
    cleanupReceipts: row.cleanupReceipts as number,
    holds: row.holds as number,
    agentTombstones: row.agentTombstones as number,
  });
}

/** A finalised, undeleted Run: released once, its agent copy receipted, its hold still held. */
export function acceptReleased(fact: CopyReleaseFact): void {
  assert(fact.releaseTable, `${fact.attemptId}: backend has no copy-release table`);
  assert.deepEqual(fact.releaseStates, ['cleaned'], `${fact.attemptId}: copy release not cleaned`);
  assert.equal(fact.cleanupReceipts, 1, `${fact.attemptId}: agent copy has no cleanup receipt`);
  assert.equal(fact.holds, 1, `${fact.attemptId}: agent hold must stay until deletion`);
  assert.deepEqual([fact.backendTombstones, fact.agentTombstones], [0, 0], `${fact.attemptId}: settled early`);
}

/** True once every fact shows a cleaned release; the settle loop stops reading then. */
export function allReleased(facts: readonly CopyReleaseFact[]): boolean {
  return facts.length > 0 && facts.every((fact) => fact.releaseTable && fact.releaseStates[0] === 'cleaned');
}

/** The release row as observed while the agent was down: what the kill interrupted. */
export function releaseAtKill(fact: CopyReleaseFact): 'pending' | 'cleaned' | 'absent' {
  assert(fact.releaseTable);
  return (fact.releaseStates[0] as 'pending' | 'cleaned' | undefined) ?? 'absent';
}

/** A released Run deleted afterwards settles exactly once on both sides and leaves no release row. */
export function acceptSettledOnce(fact: CopyReleaseFact): void {
  assert(fact.releaseTable);
  assert.deepEqual(fact.releaseStates, [], `${fact.attemptId}: copy release survived settlement`);
  assert.equal(fact.backendTombstones, 1, `${fact.attemptId}: expected one backend tombstone`);
  assert.equal(fact.agentTombstones, 1, `${fact.attemptId}: expected one agent tombstone`);
  assert.equal(fact.holds, 0, `${fact.attemptId}: agent hold survived settlement`);
}

/** No run waited on agent output space: released copies must not fill the agent pool. */
export function acceptNoOutputWait(samples: readonly QueueSample[]): void {
  const blocked = samples.filter(
    (sample) => sample.waiting === 'agent_admission' && sample.capacityBlockReason === 'output_unavailable',
  );
  assert.equal(blocked.length, 0, 'A run waited with output_unavailable');
}
