import { expect, it, vi } from 'vitest';
import type { AttemptSnapshot } from '@beetle/contracts';
import { validate } from '@beetle/contracts';
import { AdmissionWaits } from '../../src/scheduler/index.js';
import { fixture, key } from './fixtures.js';

function offered(id: number, patch: Partial<AttemptSnapshot> = {}): AttemptSnapshot {
  return { protocolVersion: '1.0', ...key(id), intentDigest: 'a'.repeat(64), state: 'offered', lastSeq: 0,
    retainedStartSeq: 0, cancelRequested: false, admission: { state: 'queued' }, ...patch };
}

it('names the latest deferral of an offered attempt and forgets it once admission moves on', () => {
  const waits = new AdmissionWaits();
  expect(waits.annotate(offered(1))).toEqual(offered(1));
  waits.record(key(1), { kind: 'deferred', reason: 'output_unavailable' });
  expect(waits.annotate(offered(1)).admissionWait).toBe('output_unavailable');
  waits.record(key(1), { kind: 'deferred', reason: 'thermal_busy' });
  expect(waits.annotate(offered(1)).admissionWait).toBe('host_busy');
  // A reason outside the wait vocabulary keeps the last known wait.
  waits.record(key(1), { kind: 'deferred', reason: 'journal_busy' });
  expect(waits.annotate(offered(1)).admissionWait).toBe('host_busy');
  expect(waits.annotate(offered(2)).admissionWait).toBeUndefined();
  const charged = offered(1, { admission: { state: 'charged' } });
  expect(waits.annotate(charged)).toEqual(charged);
  expect(waits.annotate(offered(1)).admissionWait).toBeUndefined();
  waits.record(key(1), { kind: 'deferred', reason: 'staging_busy' });
  waits.record(key(1), { kind: 'released', collection: 'finished' });
  expect(waits.annotate(offered(1)).admissionWait).toBeUndefined();
});

it('reports a wait for CPU as its own contract value (decision 066)', () => {
  const waits = new AdmissionWaits();
  waits.record(key(1), { kind: 'deferred', reason: 'cpu_unavailable' });
  const snapshot = waits.annotate(offered(1));
  expect(snapshot.admissionWait).toBe('cpu_unavailable');
  expect(validate('AttemptSnapshot', snapshot).ok).toBe(true);
});

it('stays bounded, evicting the oldest wait first', () => {
  const waits = new AdmissionWaits();
  for (let id = 1; id <= 1025; id++) waits.record(key(id), { kind: 'deferred', reason: 'concurrency' });
  expect(waits.annotate(offered(1)).admissionWait).toBeUndefined();
  expect(waits.annotate(offered(2)).admissionWait).toBe('concurrency');
  expect(waits.annotate(offered(1025)).admissionWait).toBe('concurrency');
});

it('reports each completed drive to the progress observer', async () => {
  const onProgress = vi.fn();
  const { loop, scanRunnable, drive } = fixture({ onProgress });
  drive.mockResolvedValue({ kind: 'deferred', reason: 'output_unavailable' });
  scanRunnable.mockImplementation(async page =>
    page.lane === 'queued' ? { attempts: [key(4)] } : page.lane === 'delivery' ? { attempts: [], through: 0 } : { attempts: [] });
  loop.start(); await vi.advanceTimersByTimeAsync(0);
  expect(onProgress).toHaveBeenCalledWith(key(4), { kind: 'deferred', reason: 'output_unavailable' });
});
