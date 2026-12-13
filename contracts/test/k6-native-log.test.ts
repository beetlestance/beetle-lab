import { describe, expect, it } from 'vitest';
import {
  K6_NATIVE_LOG_BYTES,
  K6_NATIVE_LOG_MARKER_BYTES,
  NativeLogCapture,
  captureNativeLogDays,
  nativeLogExpiresAt,
  nativeLogMarker,
  nativeLogReadable,
} from '../src/k6-native-log/index.js';
import { artifactDownload } from '../src/artifact-download.js';
const text = (bytes: Uint8Array | null) => new TextDecoder().decode(bytes!);
describe('raw k6 log capture', () => {
  it('keeps a complete log byte for byte when it fits', () => {
    const capture = new NativeLogCapture();
    capture.push(new TextEncoder().encode('{"level":"error","msg":"a"}\n'));
    capture.push(new TextEncoder().encode('{"level":"warning","msg":"b"}\n'));
    capture.end();
    expect(text(capture.snapshot())).toBe('{"level":"error","msg":"a"}\n{"level":"warning","msg":"b"}\n');
  });
  it('keeps exactly the ceiling without a marker, and truncates one byte beyond it', () => {
    const exact = new NativeLogCapture();
    exact.push(new Uint8Array(K6_NATIVE_LOG_BYTES).fill(65));
    exact.end();
    expect(exact.snapshot()).toHaveLength(K6_NATIVE_LOG_BYTES);
    const over = new NativeLogCapture();
    over.push(new Uint8Array(K6_NATIVE_LOG_BYTES).fill(65));
    over.push(Uint8Array.of(66));
    over.end();
    const bytes = over.snapshot()!;
    const kept = K6_NATIVE_LOG_BYTES - K6_NATIVE_LOG_MARKER_BYTES;
    expect(bytes.length).toBeLessThanOrEqual(K6_NATIVE_LOG_BYTES);
    expect(text(bytes)).toBe('A'.repeat(kept) + nativeLogMarker('truncated', kept, K6_NATIVE_LOG_BYTES + 1));
    expect(over.observedBytes).toBe(K6_NATIVE_LOG_BYTES + 1);
  });
  it('keeps counting after the buffer is full and stays within the ceiling for any input', () => {
    const capture = new NativeLogCapture();
    for (let i = 0; i < 40; i++) capture.push(new Uint8Array(65_536).fill(67));
    capture.end();
    expect(capture.snapshot()!.length).toBeLessThanOrEqual(K6_NATIVE_LOG_BYTES);
    expect(text(capture.snapshot())).toContain(`of ${40 * 65_536} bytes`);
  });
  it('never cuts a multi-byte character in half', () => {
    const capture = new NativeLogCapture();
    const kept = K6_NATIVE_LOG_BYTES - K6_NATIVE_LOG_MARKER_BYTES;
    capture.push(new Uint8Array(kept - 1).fill(65));
    capture.push(new TextEncoder().encode('é'.repeat(200)));
    capture.end();
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(capture.snapshot()!);
    expect(decoded.startsWith('A'.repeat(kept - 1) + '\n[beetle-lab:')).toBe(true);
  });
  it('marks a capture without real EOF, and returns null when nothing was observed', () => {
    const capture = new NativeLogCapture();
    capture.push(new TextEncoder().encode('partial'));
    expect(text(capture.snapshot())).toBe('partial' + nativeLogMarker('interrupted', 7, 7));
    const empty = new NativeLogCapture();
    empty.end();
    expect(empty.snapshot()).toBeNull();
  });
  it('downloads as UTF-8 text', () => {
    expect(artifactDownload({ artifactId: '00000000-0000-4000-8000-000000000001', kind: 'k6-native-log' })).toMatchObject({
      contentType: 'text/plain; charset=utf-8',
      extension: 'txt',
    });
  });
});
describe('raw k6 log retention', () => {
  const requestedAt = '2026-01-01T00:00:00.000Z';
  const start = Date.parse(requestedAt);
  const day = 86_400_000;
  it('defaults to 90 days, accepts 0 to 365000 and refuses anything else', () => {
    expect(captureNativeLogDays(undefined)).toBe(90);
    expect(captureNativeLogDays('0')).toBe(0);
    expect(captureNativeLogDays('7')).toBe(7);
    expect(captureNativeLogDays('365000')).toBe(365000);
    for (const value of ['', '-1', '07', '1.5', '365001', ' 9', 'off', '9999999']) {
      expect(() => captureNativeLogDays(value)).toThrow(RangeError);
    }
  });
  it('is readable strictly before requestedAt plus the window and not at the boundary', () => {
    expect(nativeLogExpiresAt({ requestedAt, days: 90 })).toBe(start + 90 * day);
    expect(nativeLogReadable({ requestedAt, pinned: false, days: 90, now: start + 90 * day - 1 })).toBe(true);
    expect(nativeLogReadable({ requestedAt, pinned: false, days: 90, now: start + 90 * day })).toBe(false);
    expect(nativeLogReadable({ requestedAt, pinned: false, days: 1, now: start + day - 1 })).toBe(true);
    expect(nativeLogReadable({ requestedAt, pinned: false, days: 1, now: start + day })).toBe(false);
  });
  it('keeps a pinned run readable past the window, but not when reads are off', () => {
    expect(nativeLogReadable({ requestedAt, pinned: true, days: 90, now: start + 1000 * day })).toBe(true);
    expect(nativeLogReadable({ requestedAt, pinned: true, days: 0, now: start })).toBe(false);
    expect(nativeLogReadable({ requestedAt, pinned: false, days: 0, now: start })).toBe(false);
  });
  it('fails closed on an unreadable time or an out-of-range window', () => {
    expect(nativeLogReadable({ requestedAt: 'not a time', pinned: true, days: 90, now: start })).toBe(false);
    expect(nativeLogReadable({ requestedAt, pinned: false, days: -1, now: start })).toBe(false);
    expect(nativeLogReadable({ requestedAt, pinned: false, days: 1.5, now: start })).toBe(false);
  });
});
describe('raw k6 log and exports', () => {
  it('cannot ride in a standalone export result, whose only artefact is the script', async () => {
    const { readFile } = await import('node:fs/promises');
    const { validate } = await import('../src/validate.js');
    const value = JSON.parse(await readFile(new URL('../fixtures/export-v1/result.json', import.meta.url), 'utf8')) as {
      artifact: Record<string, unknown>;
    };
    expect(validate('StandaloneExportResult', value).ok).toBe(true);
    const relabelled = { ...value, artifact: { ...value.artifact, kind: 'k6-native-log', relativePath: 'k6-native-log.txt' } };
    expect(validate('StandaloneExportResult', relabelled).ok).toBe(false);
  });
});
