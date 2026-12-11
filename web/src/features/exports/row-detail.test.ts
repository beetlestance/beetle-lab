import { expect, it } from 'vitest';
import type { ExportJob } from '@beetle/contracts/api';
import { exportJob, revision } from './fixtures.js';
import { rowDetail } from './rowDetail.js';

const job = (over: Partial<ExportJob>) => ({ ...exportJob(), ...over }) as ExportJob;
const sha = 'a'.repeat(64);
const input = (n: number) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, sha256: sha, bytes: 10 });

it('explains waiting, cancelled and unconfirmed rows from the job alone', () => {
  expect(rowDetail(job({ state: 'queued' }), undefined)).toBe('waiting for a free slot');
  const cancelled = { state: 'cancelled', cancellationRequested: true, reason: 'cancelled' } as const;
  expect(rowDetail(job({ ...cancelled, cancelledBy: 'user' }), undefined)).toBe('cancelled on request');
  expect(rowDetail(job({ ...cancelled, cancelledBy: 'system' }), undefined)).toBe('stopped by the agent');
  expect(rowDetail(job(cancelled), undefined)).toBe('cancelled');
  expect(rowDetail(job({ state: 'unknown', reason: 'execution_lost' }), undefined)).toBe('agent stopped mid-build');
  expect(rowDetail(job({ state: 'unknown', reason: 'ownership_unknown' }), undefined)).toBe('outcome not confirmed');
});

it('names who saved the revision, its inputs and its secrets, and nothing it does not record', () => {
  const saved = { ...revision(), savedBy: 'Meera', inputManifest: [input(1), input(2)] };
  expect(rowDetail(job({ state: 'ready' }), saved)).toBe('saved by Meera, 2 inputs');
  expect(rowDetail(job({ state: 'generating' }), { ...saved, savedBy: null, inputManifest: [input(1)] })).toBe(
    '1 input',
  );
  expect(rowDetail(job({ state: 'generating' }), { ...saved, savedBy: null, inputManifest: [] })).toBe('');
  const secret = { ...saved, config: { ...saved.config, secrets: [{ name: 'TOKEN' }] } };
  expect(rowDetail(job({ state: 'failed', reason: 'unsupported_secrets' }), secret)).toBe('uses 1 secret');
  expect(rowDetail(job({ state: 'generating' }), undefined)).toBe('');
});
