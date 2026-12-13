import {createHash} from 'node:crypto';
import {lstat, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {afterEach, beforeEach, expect, it} from 'vitest';
import {K6_NATIVE_LOG_BYTES, K6_NATIVE_LOG_FILE, K6_NATIVE_LOG_KIND, NativeLogCapture} from '@beetle/contracts/k6-native-log';
import {fixture, native, resetNative} from './fixtures.js';
const cleanups: (() => Promise<void>)[] = [];
beforeEach(resetNative); afterEach(async () => {await Promise.all(cleanups.splice(0).map(clean => clean()));});
it('publishes captured raw stderr as an ordinary sealed artefact with exact custody', async () => {
  const f = await fixture(); cleanups.push(f.cleanup);
  const capture = new NativeLogCapture(); capture.push(new TextEncoder().encode('{"level":"error","msg":"dial tcp 10.0.0.1:443: refused"}\n')); capture.end();
  native.nativeLog = capture.snapshot()!;
  const result = await f.run(); expect(result.ok).toBe(true);
  const artifact = result.result!.artifacts.find(value => value.kind === K6_NATIVE_LOG_KIND)!;
  expect(artifact.relativePath).toBe(K6_NATIVE_LOG_FILE);
  const bytes = await readFile(join(f.outputRoot, artifact.relativePath));
  expect(bytes.toString('utf8')).toBe('{"level":"error","msg":"dial tcp 10.0.0.1:443: refused"}\n');
  expect(artifact.bytes).toBe(bytes.length); expect(createHash('sha256').update(bytes).digest('hex')).toBe(artifact.sha256);
  expect((await lstat(join(f.outputRoot, artifact.relativePath))).mode & 0o777).toBe(0o600);
});
it('writes no raw log artefact when nothing was observed', async () => {
  const f = await fixture(); cleanups.push(f.cleanup); const result = await f.run();
  expect(result.ok).toBe(true); expect(result.result!.artifacts.some(value => value.kind === K6_NATIVE_LOG_KIND)).toBe(false);
});
it('refuses a native log above the reserved ceiling instead of writing it', async () => {
  const f = await fixture(); cleanups.push(f.cleanup); native.nativeLog = new Uint8Array(K6_NATIVE_LOG_BYTES + 1).fill(65);
  const result = await f.run(); expect(result.ok).toBe(false);
});
