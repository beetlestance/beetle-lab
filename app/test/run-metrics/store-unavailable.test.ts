import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { ArchiveIO } from '../../src/application/run-metrics/io.js';
import { OutputByteError } from '../../src/ports/output-bytes.js';
import type { OutputByteErrorCode } from '../../src/ports/output-bytes.js';
import { record } from '../files/output-bytes/fixture.js';

function io(code: OutputByteErrorCode) {
  const bytes = { read: () => ({ result: Promise.reject(new OutputByteError(code)), settled: Promise.resolve() }) };
  const digest = () => { const hash = createHash('sha256'); return { update: (value: Uint8Array) => { hash.update(value); }, hex: () => hash.digest('hex') }; };
  return new ArchiveIO(bytes, digest, { signal: new AbortController().signal, deadline: performance.now() + 5000, check: () => undefined });
}

it('reports an unreachable external store as store_unavailable, so nothing is recorded as missing', async () => {
  const value = record(Buffer.from('{}'));
  await expect(io('unavailable').json(value)).rejects.toMatchObject({ name: 'MetricReadError', code: 'store_unavailable' });
});
it.each(['io', 'integrity', 'custody_missing'] as const)('keeps a %s read failure unavailable as before', async (code) => {
  await expect(io(code).json(record(Buffer.from('{}')))).rejects.toMatchObject({ name: 'MetricReadError', code: 'unavailable' });
});
