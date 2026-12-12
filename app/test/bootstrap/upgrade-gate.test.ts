import Fastify from 'fastify';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { apiOperations } from '@beetle/contracts/api';
import { apiRoutePath } from '../../src/adapters/inbound/http/api-route.js';
import { guardUpgrade, UpgradeGate } from '../../src/bootstrap/upgrade-gate.js';
import { parseUpgradeControl, readUpgradeControl, UPGRADE_CONTROL_FILE } from '../../src/bootstrap/upgrade-control.js';

const fence = '00000000-0000-4000-8000-0000000000f1';
const other = '00000000-0000-4000-8000-0000000000f2';
const now = () => new Date('2026-12-11T10:00:00.000Z');
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'beetle-upgrade-gate-'));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});
const conflict = { name: 'ApiFault', code: 'conflict' };

it('drains on request, survives a restart and lifts on cancel', async () => {
  const gate = await UpgradeGate.open({ directory, now });
  expect([gate.phase(), gate.closed(), gate.operationId()]).toEqual(['open', false, null]);
  await gate.startDrain();
  const drained = gate.operationId();
  expect([gate.phase(), gate.closed()]).toEqual(['draining', true]);
  await gate.startDrain();
  expect(gate.operationId()).toBe(drained);
  const reopened = await UpgradeGate.open({ directory, now });
  expect([reopened.phase(), reopened.operationId()]).toEqual(['draining', drained]);
  await expect(reopened.activate(fence)).rejects.toMatchObject(conflict);
  await reopened.cancelDrain();
  await reopened.cancelDrain();
  expect((await UpgradeGate.open({ directory, now })).phase()).toBe('open');
  expect((await readdir(directory)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
});

it('hands a drain over to the host fence and activates only that operation', async () => {
  await (await UpgradeGate.open({ directory, now })).startDrain();
  const gate = await UpgradeGate.open({ fence, directory, now });
  expect([gate.phase(), gate.closed(), gate.operationId()]).toEqual(['fenced', true, fence]);
  expect((await readUpgradeControl(directory)).drain).toBeNull();
  await expect(gate.startDrain()).rejects.toMatchObject(conflict);
  await expect(gate.cancelDrain()).rejects.toMatchObject(conflict);
  await expect(gate.activate(other)).rejects.toMatchObject(conflict);
  await gate.activate(fence);
  await gate.activate(fence);
  expect([gate.phase(), gate.closed()]).toEqual(['activated', false]);
  const control = await readUpgradeControl(directory);
  expect(control.activations).toEqual([{ operationId: fence, activatedAt: '2026-12-11T10:00:00.000Z' }]);
  expect((await UpgradeGate.open({ fence, directory, now })).phase()).toBe('activated');
  // After the host clears the fence the record is history: a later fence starts closed.
  expect((await UpgradeGate.open({ fence: other, directory, now })).phase()).toBe('fenced');
});

it('refuses drain and activation without a control directory and keeps the host fence closed', async () => {
  const gate = await UpgradeGate.open({ fence });
  expect(gate.closed()).toBe(true);
  await expect(gate.activate(fence)).rejects.toMatchObject(conflict);
  expect(gate.closed()).toBe(true);
  await expect((await UpgradeGate.open({})).startDrain()).rejects.toMatchObject(conflict);
});

it('keeps at most eight activations, oldest first out', async () => {
  const ids = Array.from({ length: 9 }, (_, i) => `00000000-0000-4000-8000-0000000000${(16 + i).toString(16)}`);
  for (const id of ids) await (await UpgradeGate.open({ fence: id, directory, now })).activate(id);
  const control = await readUpgradeControl(directory);
  expect(control.activations.map((row) => row.operationId)).toEqual(ids.slice(1));
});

it('parses the control strictly and fails a corrupt file closed', async () => {
  const valid = { version: 1, drain: null, activations: [] };
  expect(parseUpgradeControl(JSON.stringify(valid))).toEqual(valid);
  for (const bad of [
    '{',
    JSON.stringify({ ...valid, extra: 1 }),
    JSON.stringify({ ...valid, version: 2 }),
    JSON.stringify({ ...valid, drain: { operationId: 'x', startedAt: '2026-12-11T10:00:00.000Z' } }),
    JSON.stringify({ ...valid, drain: { operationId: fence, startedAt: 'yesterday' } }),
    JSON.stringify({ ...valid, activations: [{ operationId: fence, activatedAt: '2026-12-11T10:00:00.000Z' }, { operationId: fence, activatedAt: '2026-12-11T10:00:00.000Z' }] }),
  ])
    expect(() => parseUpgradeControl(bad), bad).toThrow('Invalid upgrade control');
  await writeFile(join(directory, UPGRADE_CONTROL_FILE), JSON.stringify({ ...valid, extra: 1 }));
  await expect(UpgradeGate.open({ directory })).rejects.toThrow('Invalid upgrade control');
  await writeFile(join(directory, UPGRADE_CONTROL_FILE), 'x'.repeat(4097));
  await expect(UpgradeGate.open({ directory })).rejects.toThrow('Invalid upgrade control');
});

it('refuses new work while draining and accepts it again after cancel, per request', async () => {
  const server = Fastify();
  server.setErrorHandler((error: { statusCode?: number; code?: string }, _request, reply) => {
    void reply.code(error.statusCode ?? 500).send({ code: error.code });
  });
  const gate = await guardUpgrade(server, { upgradeControl: directory });
  const create = apiOperations.find((item) => item.name === 'createRun')!;
  const url = create.path.replace(/\{[A-Za-z]+\}/g, fence);
  server.route({ method: create.method, url: apiRoutePath(create.path), handler: async () => ({ ok: true }) });
  await server.ready();
  try {
    expect((await server.inject({ method: create.method, url, payload: {} })).statusCode).toBe(200);
    await gate.startDrain();
    const refused = await server.inject({ method: create.method, url, payload: {} });
    expect([refused.statusCode, refused.json()]).toEqual([503, { code: 'upgrade_pending' }]);
    await gate.cancelDrain();
    expect((await server.inject({ method: create.method, url, payload: {} })).statusCode).toBe(200);
    expect(JSON.parse(await readFile(join(directory, UPGRADE_CONTROL_FILE), 'utf8'))).toEqual({ version: 1, drain: null, activations: [] });
  } finally {
    await server.close();
  }
});
