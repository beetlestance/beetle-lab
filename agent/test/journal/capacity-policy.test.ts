import { expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { CapacityPolicyValue } from '../../src/admission/index.js';
import type { Journal } from '../../src/journal/index.js';
import { admissionFixture, configuration, now, observation, reserved } from '../admission/fixtures.js';

const f = admissionFixture();
const at = now + 1; // after the fixture's synthetic sample
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
function docker() {
  const value = observation(at);
  value.capacityProvenance = { ...value.capacityProvenance, cpuMillis: 'docker-info', memoryBytes: 'docker-info' };
  return value;
}
async function policy(journal: Journal, n?: number, cpuMillis = 4800, memoryBytes = 4800, expectedVersion = 0) {
  const request = n === undefined ? {} : { request: { requestId: id(n), expectedVersion, pool: { cpuMillis, memoryBytes } } };
  return (await journal.admission({ kind: 'capacityPolicy', now: at, ...request })) as CapacityPolicyValue;
}
async function opened(path: string): Promise<Journal> {
  const journal = await f.configured(path);
  await journal.admission({ kind: 'observe', observation: docker() });
  return journal;
}

it('adopts a grown pool durably, keeps it across restart and resets it when the installed baseline changes', async () => {
  const path = f.path();
  let journal = await opened(path);
  expect((await policy(journal)).policy).toEqual({
    version: 0,
    baseline: { cpuMillis: 4000, memoryBytes: 4000 },
    adopted: { cpuMillis: 4000, memoryBytes: 4000 },
  });
  const grown = await policy(journal, 1);
  expect(grown.receipt).toMatchObject({ requestId: id(1), state: 'adopted', version: 1 });
  expect(grown.configuration.pool).toMatchObject({ cpuMillis: 4800, memoryBytes: 4800, pids: 40 });
  expect((await policy(journal, 1)).receipt).toEqual(grown.receipt);
  await expect(policy(journal, 1, 4700)).rejects.toMatchObject({ code: 'conflict' });
  expect((await policy(journal, 2, 9000, 4800, 1)).receipt).toMatchObject({ state: 'refused', reason: 'above_limit' });
  await f.close(journal);
  journal = await opened(path);
  const restarted = await policy(journal);
  expect(restarted.policy).toMatchObject({ version: 1, adopted: { cpuMillis: 4800, memoryBytes: 4800 } });
  expect(restarted.configuration.pool.cpuMillis).toBe(4800);
  const installed = configuration();
  installed.pool.memoryBytes = 4500;
  await journal.admission({ kind: 'configure', configuration: installed });
  expect((await policy(journal)).policy).toMatchObject({ version: 2, adopted: { cpuMillis: 4000, memoryBytes: 4500 } });
  await f.close(journal);
});

it('keeps a lowering pending while a reservation is charged', async () => {
  const path = f.path();
  const journal = await opened(path);
  await policy(journal, 1);
  const offer = f.job(1);
  await f.enqueue(journal, offer, at);
  expect(reserved(await f.admit(journal, offer, at)).status).toBeDefined();
  const lowered = await policy(journal, 2, 4000, 4000, 1);
  expect(lowered.receipt).toMatchObject({ state: 'pending', version: 2 });
  expect(lowered.pending).toBe(true);
  expect(lowered.configuration.pool.cpuMillis).toBe(4800);
  expect((await policy(journal)).pending).toBe(true);
  await f.close(journal);
  const db = new DatabaseSync(path);
  try {
    const row = db.prepare('SELECT capacity_policy_json FROM admission_settings WHERE id=1').get();
    expect(JSON.parse(String(row?.capacity_policy_json))).toMatchObject({ version: 2, adopted: { cpuMillis: 4800 } });
  } finally {
    db.close();
  }
});

it('refuses malformed policy commands before touching the journal', async () => {
  const journal = await opened(f.path());
  const bad = [
    { kind: 'capacityPolicy', now, extra: 1 },
    { kind: 'capacityPolicy', now, request: { requestId: 'ABCDEF00-0000-4000-8000-000000000001', expectedVersion: 0, pool: { cpuMillis: 1, memoryBytes: 1 } } },
    { kind: 'capacityPolicy', now, request: { requestId: id(1), expectedVersion: 0, pool: { cpuMillis: 0, memoryBytes: 1 } } },
    { kind: 'capacityPolicy', now, request: { requestId: id(1), expectedVersion: -1, pool: { cpuMillis: 1, memoryBytes: 1 } } },
  ];
  for (const input of bad) await expect(journal.admission(input as never)).rejects.toMatchObject({ code: 'invalid_input' });
  expect((await policy(journal)).policy.version).toBe(0);
  await f.close(journal);
});
