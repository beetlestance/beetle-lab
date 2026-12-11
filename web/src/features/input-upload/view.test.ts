import { expect, it } from 'vitest';
import type { InputRecord } from '@beetle/contracts/api';
import { input } from './test-fixtures.js';
import { fileFacts, partOf, uploadStage } from './view.js';
import type { UploadState } from './workflow.js';

const idle: UploadState = { phase: 'idle', busy: false, message: '', retained: false };
const draft = (over: Partial<UploadState>, record?: Partial<InputRecord>): UploadState => ({
  ...idle,
  retained: true,
  ...over,
  ...(record ? { record: input({ bytes: 100, ...record }) } : {}),
});
const chosen = (bytes: number) => new File([new Uint8Array(bytes)], 'orders.csv');

it('picks the board from the chosen file before a draft starts', () => {
  expect(uploadStage(idle, undefined)).toBe('choose');
  expect(uploadStage(idle, chosen(10))).toBe('ready');
  expect(uploadStage(idle, chosen(8 * 1024 * 1024 + 1))).toBe('too-large');
});

it('follows only the confirmed record once a draft starts', () => {
  expect(uploadStage(draft({ busy: true, phase: 'prepare' }), undefined)).toBe('checking');
  expect(uploadStage(draft({ phase: 'prepare' }), undefined)).toBe('attention');
  expect(uploadStage(draft({ busy: true, phase: 'resume' }, { state: 'staging', offset: 40 }), undefined)).toBe(
    'uploading',
  );
  expect(uploadStage(draft({ phase: 'refresh' }, { state: 'staging', offset: 40 }), undefined)).toBe('stopped');
  expect(uploadStage(draft({ phase: 'resume' }, { state: 'staging', offset: 40 }), undefined)).toBe('stopped');
  expect(uploadStage(draft({ phase: 'stopped' }, { state: 'staging', offset: 40 }), undefined)).toBe('attention');
  expect(uploadStage(draft({ busy: true, phase: 'resume' }, { state: 'staging', offset: 100 }), undefined)).toBe(
    'publishing',
  );
  expect(uploadStage(draft({ phase: 'replay-seal' }, { state: 'staging', offset: 100 }), undefined)).toBe('attention');
  expect(uploadStage(draft({ phase: 'publishing' }, { state: 'publishing', offset: 100 }), undefined)).toBe(
    'publishing',
  );
  expect(uploadStage(draft({ phase: 'complete' }, { state: 'published', offset: 100 }), undefined)).toBe('published');
  expect(uploadStage(draft({ phase: 'stopped' }, { state: 'failed', offset: 100 }), undefined)).toBe('failed');
  expect(uploadStage(draft({ phase: 'stopped' }, { state: 'deleted', offset: 100 }), undefined)).toBe('attention');
});

it('writes sizes the way the boards do', () => {
  expect(partOf(3_000_000, 6_200_000)).toBe('3.0 of 6.2 MB');
  expect(partOf(458_752, 1_000_000)).toBe('458.8 KB of 1.0 MB');
  expect(partOf(0, 6_200_000)).toBe('0 bytes of 6.2 MB');
  expect(fileFacts('orders.csv', 6_200_000)).toBe('6.2 MB · CSV');
  const measured = input({ state: 'published', rowCount: 48_210, columnCount: 6 });
  expect(fileFacts('orders.csv', 6_200_000, measured)).toBe('6.2 MB · 48,210 rows · 6 columns');
});
