import { rm, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { expect, it } from 'vitest';
import { K6_HISTORY_CHECKPOINT_NAMES } from '@beetle/contracts/k6-live';
import { afterOpen, exitedAttempt } from './stopped-history-fixture.js';
import { fixture } from './fixtures.js';

// Stopped-runs source-only cases (tools/qualification/native-application/stopped/cases.ts): files
// unlinked or a slot rewritten after the installation's own stopped read opens its descriptor, through
// the `stoppedHistoryPorts` hook. The packaged stack cannot hold that millisecond window open. Every
// such read must leave the absence committed with no history, never a shorter or rewritten prefix.
const environments = fixture();
const slot = K6_HISTORY_CHECKPOINT_NAMES[0];

async function closedWith(ports: ReturnType<typeof afterOpen>) {
  const f = await exitedAttempt(environments, { publish: true, ports });
  expect(ports.fired()).toBe(true);
  const absence = await f.journal.readOutputAbsence(f.key);
  expect(absence?.admission).toEqual({ state: 'released', disposition: 'settled' });
  expect(await f.journal.readStoppedHistoryClosure(f.key)).toEqual({ absence, observation: null });
  return f;
}

it('deletion during a read: an archive unlinked after the agent opens it commits no history', async () => {
  await closedWith(afterOpen('metric-windows.ndjson', (path) => unlink(path)));
});

it('deletion during a read: a checkpoint slot unlinked after the agent opens it commits no history', async () => {
  await closedWith(afterOpen(slot, (path) => unlink(path)));
});

it('deletion during a read: the output root removed after the agent opens the index commits no history', async () => {
  await closedWith(afterOpen('metric-index.ndjson', (path) => rm(dirname(path), { recursive: true, force: true })));
});

it('stop during a checkpoint write: a slot rewritten while the agent reads it commits no history', async () => {
  await closedWith(afterOpen(slot, (path) => writeFile(path, Buffer.alloc(64, 0x7b))));
});

it('an untouched read through the same hook still commits the history', async () => {
  const ports = afterOpen(slot, async () => undefined);
  const f = await exitedAttempt(environments, { publish: true, ports });
  expect(ports.fired()).toBe(true);
  const record = await f.journal.readStoppedHistoryClosure(f.key);
  expect(JSON.parse(record!.observation!.json)).toMatchObject({ scope: f.key, samples: [{ sequence: 1 }] });
});
