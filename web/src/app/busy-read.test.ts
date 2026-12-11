import { describe, expect, it } from 'vitest';
import type { ApiClientFailure } from '@beetle/contracts/api';
import { ApiFailure } from './errors.js';
import { BUSY_READ_RETRIES, busyReadDelay, retryBusyRead } from './queries.js';

const refusal = (code: 'storage_unavailable' | 'capacity_unavailable' | 'internal_error', retryable = true, status = 503) =>
  new ApiFailure({
    kind: 'protocol',
    status,
    protocol: { code, message: 'Storage unavailable', retryable, requestId: crypto.randomUUID(), fields: [] },
  } as unknown as ApiClientFailure);

describe('retryBusyRead', () => {
  it('retries a retryable storage or capacity refusal a bounded number of times', () => {
    expect(retryBusyRead(0, refusal('storage_unavailable'))).toBe(true);
    expect(retryBusyRead(0, refusal('capacity_unavailable'))).toBe(true);
    expect(retryBusyRead(BUSY_READ_RETRIES - 1, refusal('storage_unavailable'))).toBe(true);
    expect(retryBusyRead(BUSY_READ_RETRIES, refusal('storage_unavailable'))).toBe(false);
  });

  it('does not retry other failures', () => {
    expect(retryBusyRead(0, refusal('internal_error', true, 500))).toBe(false);
    expect(retryBusyRead(0, refusal('storage_unavailable', false))).toBe(false);
    expect(retryBusyRead(0, new Error('boom'))).toBe(false);
  });

  it('backs off within a second in total', () => {
    const total = Array.from({ length: BUSY_READ_RETRIES }, (_, i) => busyReadDelay(i)).reduce((a, b) => a + b, 0);
    expect(total).toBeLessThan(1000);
  });
});
