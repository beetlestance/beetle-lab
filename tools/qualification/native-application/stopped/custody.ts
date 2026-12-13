/**
 * Offline exactly-once custody after every peer stopped: one finalisation receipt per attempt, the
 * same history row count on the agent and the backend, and the agent's charge of history + 256 B.
 */
import assert from 'node:assert/strict';
import type { Fixture } from '../compose/fixture.js';
import { record } from '../../resources/values.js';
import { STOPPED_HISTORY_ROW_ALLOWANCE, stoppedCases } from './cases.js';
import type { CaseRecord } from './case.js';
import { agentCustody, backendCustody } from './offline.js';
import type { AgentCustody, BackendCustody } from './offline.js';

export interface CustodyFact {
  id: string;
  receipts: number;
  closures: number;
  agentHistoryBytes: number[];
  agentChargedBytes: number[];
  backendHistoryBytes: number[];
}

export function custodyFact(id: string, agent: AgentCustody, backend: BackendCustody): CustodyFact {
  return {
    id,
    receipts: backend.absenceReceipts + backend.deliveryReceipts,
    closures: agent.absenceClosures + agent.deliveryClosures,
    agentHistoryBytes: agent.observations.map((row) => row.bytes),
    agentChargedBytes: agent.observations.map((row) => row.charged),
    backendHistoryBytes: backend.histories,
  };
}

/** A deleted run is withdrawn whole on both sides: no receipt, closure or history row remains. */
export function acceptCustody(fact: CustodyFact, retained: boolean, deleted: boolean, publicBytes: number | null) {
  if (deleted) {
    assert.deepEqual(
      [fact.receipts, fact.closures, fact.agentHistoryBytes.length, fact.backendHistoryBytes.length],
      [0, 0, 0, 0],
      `${fact.id}: deletion left custody rows`,
    );
    return;
  }
  assert.equal(fact.receipts, 1, `${fact.id}: expected exactly one backend finalisation receipt`);
  assert.equal(fact.closures, 1, `${fact.id}: expected exactly one agent closure`);
  fact.agentHistoryBytes.forEach((bytes, index) =>
    assert.equal(fact.agentChargedBytes[index], bytes + STOPPED_HISTORY_ROW_ALLOWANCE),
  );
  const rows = retained ? 1 : 0;
  assert.equal(fact.agentHistoryBytes.length, rows, `${fact.id}: agent history rows`);
  assert.equal(fact.backendHistoryBytes.length, rows, `${fact.id}: backend history rows`);
  if (retained) {
    assert.equal(fact.agentHistoryBytes[0], fact.backendHistoryBytes[0]);
    assert.equal(fact.backendHistoryBytes[0], publicBytes, `${fact.id}: public reply is not the retained history`);
  }
}

export function custodyFacts(f: Fixture, installation: string, rows: readonly CaseRecord[]): CustodyFact[] {
  assert.equal(rows.length, stoppedCases.length);
  const attempts = rows.map((row) => String(row.attemptId));
  const agent = agentCustody(f, installation, attempts);
  const backend = backendCustody(f, installation, attempts);
  return stoppedCases.map((c, index) => {
    assert.equal(agent[index]!.attemptId, attempts[index]);
    assert.equal(backend[index]!.attemptId, attempts[index]);
    return custodyFact(c.id, agent[index]!, backend[index]!);
  });
}

export function acceptAllCustody(facts: readonly CustodyFact[], rows: readonly CaseRecord[]): void {
  assert.equal(facts.length, stoppedCases.length);
  stoppedCases.forEach((c, index) => {
    const history = record(rows[index]!.history);
    const publicBytes = history.status === 200 ? Number(history.bytes) : null;
    acceptCustody(facts[index]!, c.history !== 'absent', c.id === 'engine-stop', publicBytes);
  });
}
