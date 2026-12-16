import { describe, expect, it, vi } from 'vitest';
import { productLogRecord, teeProductLogs } from '../../src/otel-export/log-records.js';

const run = '7f1c2a40-3d1e-4b7a-9c55-0a1b2c3d4e5f';
const line = (value: unknown) => `${JSON.stringify(value)}\n`;

describe('product log records', () => {
  it('maps a structured line to its event, severity and allow-listed fields', () => {
    const record = productLogRecord(
      line({
        component: 'backend',
        event: 'deletion_set_aside',
        lane: 'outputs',
        runId: run,
        code: 'EACCES',
        codes: ['unknown', 'ENOSPC'],
        pending: 3,
        stalled: true,
        remote: { kind: 'transport', status: 503 },
      }),
    );
    expect(record).toEqual({
      event: 'deletion_set_aside',
      severity: 13,
      severityText: 'WARN',
      attributes: {
        'beetle.component': 'backend',
        'beetle.event': 'deletion_set_aside',
        lane: 'outputs',
        runId: run,
        code: 'EACCES',
        codes: ['unknown', 'ENOSPC'],
        pending: 3,
        stalled: true,
        'remote.kind': 'transport',
        'remote.status': 503,
      },
    });
  });

  it.each([
    ['startup_failed', 17],
    ['shutdown_deadline', 17],
    ['capabilities_unavailable', 13],
    ['storage_stall_cleared', 13],
    ['runtime_reaper', 9],
  ])('gives %s severity %d', (event, severity) => {
    expect(productLogRecord(line({ component: 'agent', event }))?.severity).toBe(severity);
  });

  it('drops free text, paths, URLs, nested depth and non-finite values', () => {
    const record = productLogRecord(
      line({
        component: 'agent',
        event: 'worker_failed',
        reason: 'ENOENT: no such file, open /data/journal.db',
        path: '/var/lib/beetle',
        url: 'http://user:pass@collector',
        script: 'export default function () { http.get(target) }',
        output: 'level=error msg="request failed"',
        nested: { deeper: { secret: 'x' } },
        codes: ['ok', 'has space'],
        latency: null,
        'bad key': 1,
      }),
    );
    expect(record?.attributes).toEqual({ 'beetle.component': 'agent', 'beetle.event': 'worker_failed' });
  });

  it.each([
    ['plain text', 'Beetle Lab OpenTelemetry export failed; the data was dropped.\n'],
    ['the local startup token line', 'Beetle Lab local startup token: abc\n'],
    ['a JSON line without an event', line({ component: 'backend' })],
    ['an event that is not a fixed name', line({ component: 'backend', event: 'Something went wrong' })],
    ['an array', line([{ component: 'backend', event: 'x' }])],
    ['a truncated object', '{"component":"backend","event":'],
    ['an oversized line', line({ component: 'backend', event: 'x', pad: 'a'.repeat(5000) })],
  ])('ignores %s', (_name, chunk) => {
    expect(productLogRecord(chunk)).toBeUndefined();
  });

  it('keeps at most 16 attributes', () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`field${index}`, index]));
    const record = productLogRecord(line({ component: 'backend', event: 'x', ...many }));
    expect(Object.keys(record!.attributes)).toHaveLength(16);
  });
});

describe('stderr tee', () => {
  it('writes first, observes strings only and undoes itself', () => {
    const order: string[] = [];
    const stream = { write: vi.fn((chunk: unknown) => (order.push(`write ${String(chunk)}`), true)) };
    const original = stream.write;
    const undo = teeProductLogs(stream as never, (chunk) => order.push(`observe ${chunk}`));
    expect(stream.write('a')).toBe(true);
    stream.write(Buffer.from('b') as never);
    undo();
    stream.write('c');
    expect(order).toEqual(['write a', 'observe a', 'write b', 'write c']);
    expect(stream.write).toBe(original);
  });

  it('keeps writing when the observer throws', () => {
    const stream = { write: vi.fn<(chunk: unknown) => boolean>(() => true) };
    const undo = teeProductLogs(stream as never, () => {
      throw new Error('export');
    });
    expect(() => stream.write('line\n')).not.toThrow();
    undo();
  });
});
