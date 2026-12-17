import { expect, it } from 'vitest';
import { deliveryFacts, linkedAgentSpans } from './delivery.js';
import { complete, lines, logs, metrics, spans, string_ } from './export-fixture.js';
import { anyValue, readExport } from './otlp.js';
const expected = { version: '2.4.0', environmentName: 'qualification' };
const canaries = ['c'.repeat(48), 'd'.repeat(48), 'e'.repeat(32), 'f'.repeat(64)];
it('accepts every signal with the expected resource and a traced backend-to-agent call', () => {
  const facts = deliveryFacts(lines(complete()), expected, canaries);
  expect(facts.problems).toEqual([]);
  expect(facts.linkedAgentSpans).toBe(1);
  expect(facts.services.backend).toMatchObject({ metricPoints: 1, serverSpans: 1, clientSpans: 1, logRecords: 0 });
  expect(facts.services.agent).toMatchObject({ metricPoints: 1, serverSpans: 1, logRecords: 1 });
});
it('names each missing signal and the missing trace link', () => {
  const facts = deliveryFacts(lines([metrics('backend', 'beetle.queue.runs')]), expected, canaries);
  expect(facts.problems).toEqual([
    'client-spans-missing:backend',
    'gauge-missing:backend',
    'logs-missing',
    'metrics-missing:agent',
    'server-spans-missing:agent',
    'server-spans-missing:backend',
    'trace-link-missing',
  ]);
});
it('fails when any canary appears anywhere, without publishing it', () => {
  const leaked = spans('backend', [{ spanId: '9'.repeat(16), kind: 2, attributes: [string_('http.route', canaries[2]!)] }]);
  const facts = deliveryFacts(lines([...complete(), leaked]), expected, canaries);
  expect(facts.problems).toEqual(['canary-exported']);
  expect(JSON.stringify(facts)).not.toContain(canaries[2]);
  expect(deliveryFacts(lines(complete()), expected, ['short']).problems).toEqual(['canary-set']);
});
it('rejects span keys outside the allow-list, free-text values and credential-like keys', () => {
  const span = (attributes: { key: string; value: unknown }[]) =>
    spans('backend', [{ spanId: '8'.repeat(16), kind: 2, attributes }]);
  const cases = [
    [span([string_('url.full', 'http://x/y')]), ['forbidden-attribute-key', 'span-attribute-key']],
    [span([string_('http.route', '/runs?token=1')]), ['span-attribute-value']],
    [span([string_('beetle.run.id', 'not-a-uuid')]), ['span-id-value']],
    [span([string_('http.target', '/a')]), ['span-attribute-key']],
  ] as const;
  for (const [batch, problems] of cases) {
    expect(deliveryFacts(lines([...complete(), batch]), expected, canaries).problems).toEqual(problems);
  }
});
it('checks the resource of every batch and the body of every log record', () => {
  const wrong = spans('agent', [{ spanId: '7'.repeat(16), kind: 2 }], { 'service.version': '0.0.1' });
  expect(deliveryFacts(lines([...complete(), wrong]), expected, canaries).problems).toEqual([
    'resource-version:agent',
  ]);
  const unknown = spans('agent', [{ spanId: '7'.repeat(16), kind: 2 }], { 'service.name': 'other' });
  expect(deliveryFacts(lines([...complete(), unknown]), expected, canaries).problems).toEqual(['unknown-service']);
  const body = logs('backend', 'storage_slow', 'storage was slow at /data');
  expect(deliveryFacts(lines([...complete(), body]), expected, canaries).problems).toEqual(['log-body']);
  const missing = spans('backend', [{ spanId: '6'.repeat(16), kind: 2 }], { 'deployment.environment.name': 'x' });
  expect(deliveryFacts(lines([...complete(), missing]), expected, canaries).problems).toEqual([
    'resource-attributes:backend',
  ]);
});
it('treats an unparsable line as a problem and links only matching parents', () => {
  expect(deliveryFacts('{"resourceSpans":[]}\nnot json\n', expected, canaries).problems).toContain('export-line');
  const received = readExport(
    lines([
      spans('backend', [{ spanId: '2'.repeat(16), kind: 3, traceId: 'b'.repeat(32) }]),
      spans('agent', [{ spanId: '3'.repeat(16), parentSpanId: '2'.repeat(16), kind: 2 }]),
    ]),
    expected,
  );
  expect(linkedAgentSpans(received)).toBe(0);
});
it('reads OTLP/JSON values, keeping unsafe 64-bit integers as text', () => {
  expect(anyValue({ intValue: '42' })).toBe(42);
  expect(anyValue({ intValue: '9223372036854775807' })).toBe('9223372036854775807');
  expect(anyValue({ arrayValue: { values: [{ stringValue: 'a' }, { boolValue: true }] } })).toEqual(['a', true]);
  expect(anyValue({ kvlistValue: {} })).toBeUndefined();
});
