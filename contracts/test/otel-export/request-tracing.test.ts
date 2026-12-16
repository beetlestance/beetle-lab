import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  agentPhase,
  agentTemplate,
  allowedSpanAttributes,
  idAttributes,
  requestTracing,
  startAgentCallSpan,
} from '../../src/otel-export/index.js';
import type { SpanStart, TracedRequest } from '../../src/otel-export/index.js';
import { installTraceSink } from '../../src/otel-export/trace-sink.js';

const run = '7f1c2a40-3d1e-4b7a-9c55-0a1b2c3d4e5f';
const org = '11111111-2222-4333-8444-555555555555';

describe('span attribute allow-list', () => {
  it('keeps named keys with fixed values and UUID ids, and drops everything else', () => {
    expect(
      allowedSpanAttributes({
        'http.request.method': 'POST',
        'http.route': '/api/v2/organizations/{organizationId}/runs',
        'http.response.status_code': 201,
        'beetle.run.id': run.toUpperCase(),
        'beetle.organization.id': 'not-a-uuid',
        'beetle.phase': 'dispatch',
        'url.full': 'http://lab/api?token=secret',
        'http.request.header.authorization': 'Bearer abc',
        'beetle.script': 'export default function () {}',
        'error.type': 'connection refused by host',
        'beetle.request.aborted': true,
        'http.response.status_code.extra': 1.5,
      }),
    ).toEqual({
      'http.request.method': 'POST',
      'http.route': '/api/v2/organizations/{organizationId}/runs',
      'http.response.status_code': 201,
      'beetle.run.id': run,
      'beetle.phase': 'dispatch',
      'beetle.request.aborted': true,
    });
  });

  it('drops non-integer numbers, route text with a query and keeps at most 16 attributes', () => {
    expect(allowedSpanAttributes({ 'http.response.status_code': 200.5, 'http.route': '/x?y=1' })).toEqual({});
    const many = Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [`beetle.n${'a'.repeat(index + 1)}.id`, run]),
    );
    expect(Object.keys(allowedSpanAttributes(many))).toHaveLength(16);
  });

  it('turns only UUID `<name>Id` route parameters into ids', () => {
    expect(idAttributes({ organizationId: org, suiteRevisionId: run, name: 'x', folderId: '../etc', id: run })).toEqual(
      { 'beetle.organization.id': org, 'beetle.suite_revision.id': run },
    );
    expect(idAttributes(undefined)).toEqual({});
  });
});

describe('agent call naming', () => {
  it.each([
    ['PUT', `/runner/v1/attempts/${run}`, 'dispatch'],
    ['GET', `/runner/v1/attempts/${run}`, 'status'],
    ['POST', `/runner/v1/attempts/${run}/cancel-original`, 'cancel'],
    ['GET', `/runner/v1/attempts/${run}/events?after=4`, 'events'],
    ['POST', `/runner/v1/attempts/${run}/ack`, 'acknowledge'],
    ['GET', `/runner/v1/attempts/${run}/source/chunk`, 'collection'],
    ['POST', `/runner/v1/attempts/${run}/output-settlement`, 'finalization'],
    ['POST', `/runner/v1/attempts/${run}/output-retirement`, 'retirement'],
    ['PUT', `/runner/v1/attempts/${run}/export`, 'export'],
    ['GET', `/runner/v1/attempts/${run}/live-history`, 'live'],
    ['GET', '/runner/v1/capabilities', 'capacity'],
    ['PUT', '/runner/v1/capacity-policy', 'capacity'],
    ['GET', '/runner/v1/unknown', 'other'],
  ])('names %s %s as %s', (method, path, phase) => {
    const { template } = agentTemplate(path);
    expect(template).not.toContain(run);
    expect(template).not.toContain('?');
    expect(agentPhase(method, template)).toBe(phase);
  });
});

describe('request hooks', () => {
  const started: SpanStart[] = [];
  const end = vi.fn();
  afterEach(() => {
    installTraceSink(undefined);
    started.length = 0;
    end.mockReset();
  });
  function install() {
    installTraceSink({
      start: (span) => {
        started.push(span);
        return { traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01', end };
      },
    });
  }
  const request = (url: string | undefined, params: unknown = {}, headers = {}): TracedRequest => ({
    method: 'GET',
    routeOptions: { url },
    params,
    headers,
  });

  it('records nothing while trace export is off', () => {
    const tracing = requestTracing({ component: 'backend', skip: [] });
    const req = request('/api/v2/organizations/:organizationId', { organizationId: org });
    tracing.onRequest(req);
    tracing.onResponse(req, 200);
    expect(started).toEqual([]);
    expect(startAgentCallSpan('GET', '/runner/v1/capabilities')).toBeUndefined();
  });

  it('starts one span per request by route template and ends it once', () => {
    install();
    const tracing = requestTracing({ component: 'backend', skip: ['/healthz'] });
    const req = request('/api/v2/organizations/:organizationId', { organizationId: org }, { traceparent: 'tp' });
    tracing.onRequest(req);
    tracing.onRequest(request('/healthz'));
    tracing.onResponse(req, 503);
    tracing.onAbort(req);
    expect(started).toEqual([
      {
        kind: 'server',
        name: 'GET /api/v2/organizations/{organizationId}',
        attributes: {
          'http.request.method': 'GET',
          'http.route': '/api/v2/organizations/{organizationId}',
          'beetle.component': 'backend',
          'beetle.organization.id': org,
        },
        traceparent: 'tp',
      },
    ]);
    expect(end.mock.calls).toEqual([[{ statusCode: 503 }]]);
  });

  it('names unmatched routes without their URL and tags agent spans with a phase', () => {
    install();
    const tracing = requestTracing({ component: 'agent', skip: [] });
    tracing.onRequest(request(undefined));
    tracing.onRequest({ ...request('/runner/v1/attempts/:attemptId', { attemptId: run }), method: 'PUT' });
    expect(started.map((span) => span.name)).toEqual(['GET unmatched', 'PUT /runner/v1/attempts/{attemptId}']);
    expect(started[1]!.attributes).toMatchObject({ 'beetle.phase': 'dispatch', 'beetle.attempt.id': run });
  });

  it('never throws when a span end fails', () => {
    install();
    end.mockImplementation(() => {
      throw new Error('sdk');
    });
    const tracing = requestTracing({ component: 'backend', skip: [] });
    const req = request('/x');
    tracing.onRequest(req);
    expect(() => tracing.onResponse(req, 200)).not.toThrow();
  });
});
