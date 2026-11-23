import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { captureLiveMetricSnapshot, liveMetricSubsetText } from '../api/index.js';
import { validatePrimitive } from '../validate.js';
import { createK6LiveApproval, K6_LIVE_CHECKS, K6_LIVE_FAILED, K6_LIVE_REQUESTS, k6LiveSubset } from './index.js';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function input() {
  return {source: {requests: [{id: 'one', assertions: [{id: 'status'}]}]},
    scope: {organizationId: '00000000-0000-4000-8000-000000000001', workspaceId: '00000000-0000-4000-8000-000000000002',
      attemptId: '00000000-0000-4000-8000-000000000003', generation: 1},
    assignment: {specDigest: '1'.repeat(64), intentDigest: '2'.repeat(64)}, hash};
}
it('assigns a stable validated producer UUID and approved frozen subset before any runtime effects', () => {
  const source = input(); const approval = createK6LiveApproval(source);
  expect(approval.producerEpoch).toBe('83100015-5f12-80d2-a421-7b5ef4c84d14');
  expect(hash(liveMetricSubsetText(approval.subset))).toBe('4cf747714499ce4cd33a9b7771c2c1b9fc0736b0dae2aba1803d133b06ca863c');
  expect(createK6LiveApproval(input())).toEqual(approval); expect(validatePrimitive('uuid', approval.producerEpoch).ok).toBe(true);
  expect(approval.subset.selected[0]).toEqual({ordinal: 0, metric: 'http_req_duration', kind: 'trend', scope: 'execute', tags: {phase: 'execute', request: 'r0'}});
  expect(approval.subset.selected.map(row => row.metric)).toEqual(expect.arrayContaining(['http_req_failed', 'vus', 'dropped_iterations', 'beetle_requests']));
  expect(approval.subset.selected.every(row => ['execute', 'engine'].includes(row.scope) && row.tags.phase !== 'prepare')).toBe(true);
  expect(Object.isFrozen(approval.subset.selected[0]?.tags)).toBe(true); expect(Object.isFrozen(approval.scope)).toBe(true);
  source.scope.generation = 2; source.source.requests[0]!.id = 'changed'; expect(approval.scope.generation).toBe(1);
  const {targetIntervalMs, ...frameApproval} = approval; expect(targetIntervalMs).toBeNull();
  expect(() => captureLiveMetricSnapshot({version: 1, ...frameApproval, subsetDigest: hash(liveMetricSubsetText(approval.subset)),
    sourceSequence: 1, publishedSequence: 1, coalescedWindows: 0, capturedAtMs: 1000, publishedAtMs: 1000,
    startTimeMs: 0, endTimeMs: 1000, upstreamCoverage: 'unknown', series: []}, hash)).not.toThrow();
});
it('binds every unique launch field and canonicalizes UUID casing without changing authority', () => {
  const base = input(); const epoch = createK6LiveApproval(base).producerEpoch;
  for (const assignment of [{...base.assignment, specDigest: '3'.repeat(64)}, {...base.assignment, intentDigest: '3'.repeat(64)}]) {
    expect(createK6LiveApproval({...base, assignment}).producerEpoch).not.toBe(epoch);
  }
  for (const scope of [{...base.scope, generation: 2}, {...base.scope, attemptId: '00000000-0000-4000-8000-000000000004'},
    {...base.scope, organizationId: '00000000-0000-4000-8000-000000000005'}, {...base.scope, workspaceId: '00000000-0000-4000-8000-000000000006'}]) {
    expect(createK6LiveApproval({...base, scope}).producerEpoch).not.toBe(epoch);
  }
  const withHex = {...base, scope: {...base.scope, attemptId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}};
  expect(createK6LiveApproval(withHex)).toEqual(createK6LiveApproval({...withHex, scope: {...withHex.scope, attemptId: withHex.scope.attemptId.toUpperCase()}}));
});
it('rejects invalid scope, assignment and hash capabilities with fixed errors', () => {
  const base = input();
  expect(() => createK6LiveApproval({...base, assignment: {...base.assignment, specDigest: 'invalid'}})).toThrow('K6 live approval rejected');
  expect(() => createK6LiveApproval({...base, scope: {...base.scope, generation: 0}})).toThrow();
  expect(() => createK6LiveApproval({...base, hash: () => 'invalid'})).toThrow();
});

it('takes the target interval only from the validated source configuration', () => {
  const base = input();
  expect(createK6LiveApproval({...base, source: {...base.source, targetSampling: {intervalMs: 2000}}}).targetIntervalMs).toBe(2000);
  expect(createK6LiveApproval({...base, source: {...base.source, targetSampling: null}}).targetIntervalMs).toBeNull();
  for (const intervalMs of [999, 60001, 1500.5])
    expect(() => createK6LiveApproval({...base, source: {...base.source, targetSampling: {intervalMs}}})).toThrow('K6 live approval rejected');
});
it('fills complete endpoint rows (duration and failure) for up to six requests before global load series', () => {
  const source = (n: number) => ({requests: Array.from({length: n}, (_, i) => ({id: `q${i}`, assertions: [{id: 'status'}]}))});
  const label = (row: {metric: string; tags: {request?: string}}) => `${row.metric}:${row.tags.request ?? ''}`;
  const five = k6LiveSubset(source(5)).selected.map(label);
  for (let i = 0; i < 5; i++) expect(five).toEqual(expect.arrayContaining([`http_req_duration:r${i}`, `http_req_failed:r${i}`]));
  expect(five).toEqual(expect.arrayContaining(['vus:', 'vus_max:', 'dropped_iterations:']));
  const many = k6LiveSubset(source(64)); const labels = many.selected.map(label);
  expect(new Set(many.selected.flatMap(row => row.tags.request ? [row.tags.request] : [])).size).toBe(6);
  expect(labels).toEqual(expect.arrayContaining(['http_req_failed:r5', 'vus:', 'vus_max:'])); expect(labels).not.toContain('http_req_duration:r6');
  expect(many.selected).toHaveLength(20); expect(many.excludedSeries).toBe(830);
  expect(many.selected.filter(row => [K6_LIVE_REQUESTS, K6_LIVE_FAILED].includes(row.metric)).map(row => [row.metric, row.kind, row.tags]))
    .toEqual([[K6_LIVE_REQUESTS, 'counter', {phase: 'execute'}], [K6_LIVE_FAILED, 'rate', {phase: 'execute'}]]);
  expect(labels).not.toContain('beetle_requests:r0');
  for (const n of [1, 5, 6]) expect(k6LiveSubset(source(n)).selected.some(row => row.metric === K6_LIVE_REQUESTS)).toBe(false);
  expect(many.selected.some(row=>row.metric==='checks')).toBe(false);
  expect(many.selected.filter(row=>row.metric===K6_LIVE_CHECKS)).toHaveLength(1);
  expect(k6LiveSubset({requests:[{id:'one',assertions:[]}]}).selected.some(row=>row.metric===K6_LIVE_CHECKS)).toBe(false);
  expect(k6LiveSubset({requests:[{id:'one',assertions:[]}],readiness:{assertions:[{id:'health'}]}}).selected
    .some(row=>row.metric===K6_LIVE_CHECKS)).toBe(false);
});
