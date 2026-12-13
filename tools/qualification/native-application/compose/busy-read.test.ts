import {afterEach, expect, it, vi} from 'vitest';
import type {ApiClient} from '@beetle/contracts/api';
import {BUSY_READ_WINDOW_MS, busyReads, singleAttempt} from './public.js';

afterEach(() => vi.useRealTimers());
const refusal = (code: string, retryable = true, status = 503) => ({ok: false as const, error: {kind: 'protocol' as const, status,
 protocol: {code, message: 'Storage unavailable', retryable, requestId: '00000000-0000-4000-8000-000000000010', fields: []}}});
const ok = {ok: true as const, value: {result: null}};
const client = (impl: () => Promise<unknown>) => {
 const getRunResult = vi.fn(impl); const createRun = vi.fn(impl);
 return Object.assign({getRunResult, createRun} as unknown as ApiClient, {getRunResult, createRun});
};

it('reads again through the documented busy refusal of a GET, as the app does', async () => {
 vi.useFakeTimers(); let calls = 0;
 const api = client(async () => (++calls < 3 ? refusal('storage_unavailable') : ok));
 const pending = busyReads(api).getRunResult({params: {}} as never);
 await vi.advanceTimersByTimeAsync(500); expect(await pending).toEqual(ok); expect(calls).toBe(3);
});
it('never repeats a mutation, and returns any other refusal at once', async () => {
 for (const result of [refusal('storage_unavailable', false), refusal('conflict', false, 409), refusal('internal_error', true, 500), refusal('upgrade_pending')]) {
  const api = client(async () => result);
  expect(await busyReads(api).getRunResult({params: {}} as never)).toBe(result); expect(api.getRunResult).toHaveBeenCalledTimes(1);
 }
 const api = client(async () => refusal('storage_unavailable'));
 expect(await busyReads(api).createRun({} as never)).toMatchObject({ok: false}); expect(api.createRun).toHaveBeenCalledTimes(1);
});
it('returns the busy refusal once its bounded window has passed', async () => {
 let clock = 0; vi.useFakeTimers();
 const api = client(async () => { clock += 1000; return refusal('capacity_unavailable'); });
 const pending = busyReads(api, () => clock).getRunResult({params: {}} as never);
 await vi.advanceTimersByTimeAsync(5000);
 expect(await pending).toMatchObject({ok: false, error: {status: 503}});
 expect(api.getRunResult.mock.calls.length).toBeLessThanOrEqual(BUSY_READ_WINDOW_MS / 1000 + 1);
});
it('gives measurement windows the single-attempt client, so a busy refusal is one fast exchange', async () => {
 const api = client(async () => refusal('capacity_unavailable'));
 const wrapped = busyReads(api);
 expect(singleAttempt(wrapped)).toBe(api); expect(singleAttempt(api)).toBe(api);
 expect(await singleAttempt(wrapped).getRunResult({params: {}} as never)).toMatchObject({ok: false, error: {status: 503}});
 expect(api.getRunResult).toHaveBeenCalledTimes(1);
});
