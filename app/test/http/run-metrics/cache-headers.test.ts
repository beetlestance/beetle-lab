import { afterEach, expect, it } from 'vitest';
import type { RunChartHistory, RunLatencyAttribution } from '@beetle/contracts/api';
import type { RunMetricsService } from '../../../src/ports/run-metrics.js';
import { MetricReadError } from '../../../src/ports/run-metrics.js';
import { chartHistoryCache, latencyAttributionCache } from '../../../src/adapters/inbound/http/run-metrics/cache-policy.js';
import { httpFixture } from './fixture.js';

const ids = { organizationId: '00000000-0000-4000-8000-000000000001', workspaceId: '00000000-0000-4000-8000-000000000002', runId: '00000000-0000-4000-8000-000000000003', attemptId: '00000000-0000-4000-8000-000000000004' };
const scope = { kind: 'workspace' as const, organizationId: ids.organizationId, workspaceId: ids.workspaceId };
const pendingChart: RunChartHistory = { id: ids.runId, scope, attemptId: ids.attemptId, source: null, windows: 0, sampled: false, points: [], observedPeakRequestsPerSecond: null, knownRequestWindows: 0, meanVus: null, knownVusWindows: 0, reason: 'pending' };
const pendingLatency: RunLatencyAttribution = { id: ids.runId, scope, attemptId: ids.attemptId, generation: 1, manifestDigest: null, windows: 0, rise: null, reason: 'pending' };
let close: (() => Promise<void>) | undefined;
afterEach(async () => { await close?.(); close = undefined; });

function stub(chart: () => Promise<RunChartHistory>, latency: () => Promise<RunLatencyAttribution>): RunMetricsService {
  const refuse = () => Promise.reject(new MetricReadError('unavailable'));
  return { reader: { getRunChartHistory: chart, getRunLatencyAttribution: latency, getRunMetricOverview: refuse, listRunMetricSeries: refuse, getRunMetricSamples: refuse },
    lookupRunMetricSeries: refuse, readRunHistorySummary: refuse, close: async () => undefined } as unknown as RunMetricsService;
}
async function headerOf(service: RunMetricsService, path: string): Promise<{ status: number; cache: string | null }> {
  const http = await httpFixture(service); close = http.close;
  const url = `${http.origin}/api/v2/organizations/${ids.organizationId}/workspaces/${ids.workspaceId}/runs/${ids.runId}/attempts/${ids.attemptId}/metrics${path}`;
  const reply = await fetch(url, { headers: http.headers }); await reply.arrayBuffer();
  return { status: reply.status, cache: reply.headers.get('cache-control') };
}

it('marks chart reads of a run still in progress no-store, never immutable', async () => {
  const service = stub(async () => pendingChart, async () => pendingLatency);
  expect(await headerOf(service, '/chart-history')).toEqual({ status: 200, cache: 'no-store' });
  await close?.(); close = undefined;
  expect(await headerOf(service, '/latency-attribution')).toEqual({ status: 200, cache: 'no-store' });
});
it('keeps refused chart reads no-store', async () => {
  const service = stub(() => Promise.reject(new MetricReadError('unavailable')), () => Promise.reject(new MetricReadError('unavailable')));
  const missing = await headerOf(service, '/chart-history');
  expect(missing.status).not.toBe(200); expect(missing.cache).toBe('no-store');
});
it('caches only replies derived from a published archive', () => {
  const source = {} as NonNullable<RunChartHistory['source']>;
  expect(chartHistoryCache({ ...pendingChart, source, reason: null })).toBe('private, max-age=31536000, immutable');
  expect(chartHistoryCache({ ...pendingChart, source, reason: 'too_large' })).toBe('private, max-age=31536000, immutable');
  for (const reason of ['pending', 'not_recorded', 'unsupported_format', 'unavailable'] as const) {
    expect(chartHistoryCache({ ...pendingChart, reason })).toBe('no-store');
    expect(latencyAttributionCache({ ...pendingLatency, reason })).toBe('no-store');
  }
  const decided = { ...pendingLatency, manifestDigest: 'a'.repeat(64) };
  for (const reason of ['incomplete_coverage', 'too_large', 'too_few_windows', 'no_rise'] as const)
    expect(latencyAttributionCache({ ...decided, reason })).toBe('private, max-age=31536000, immutable');
  expect(latencyAttributionCache({ ...decided, reason: 'unavailable' })).toBe('no-store');
});
