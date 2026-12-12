import { afterEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { parseCheckStorageOptions, parseLocalOptions } from '../local/config.js';
import { runLocalSetupCli } from '../local-cli.js';
import { STORAGE_COMMITS } from '../src/storage.js';
import type { CommitProbe } from '../src/storage.js';
const roots: string[] = [];
const args = (directory = '/synthetic/local'): string[] => ['--directory', directory, '--uid', String(process.getuid!()),
  '--gid', String(process.getgid!()), '--docker-gid', '0', '--docker-socket', '/synthetic/docker.sock', '--port', '8080', '--revision', 'abc123'];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(path => fs.rm(path, { recursive: true, force: true }))); });
it('accepts reordered exact pairs, deterministic default instance and explicit instance', () => {
  const first = parseLocalOptions(args()); expect(first.instance).toMatch(/^lab-[a-f0-9]{12}$/);
  const input = args(); const reordered = [...input.slice(2), ...input.slice(0, 2)];
  expect(parseLocalOptions(reordered)).toEqual(first);
  expect(parseLocalOptions([...input, '--instance', 'synthetic-two']).instance).toBe('synthetic-two');
});
it.each([
  ['--port', '0'], ['--port', '65536'], ['--port', '08'], ['--uid', '0'], ['--gid', '0'], ['--docker-gid', '-1'],
  ['--revision', 'bad/tag'], ['--revision', 'latest\n'], ['--directory', '/synthetic/../local'],
  ['--directory', '/synthetic/$secret'], ['--directory', '/synthetic/a,b'], ['--directory', '/synthetic/a:b'],
  ['--directory', '/synthetic/a\nb'], ['--directory', '/synthetic/a\tb'], ['--docker-socket', 'relative'],
])('rejects invalid field %s %s', (key, value) => {
  const input = args(); input[input.indexOf(key) + 1] = value;
  expect(() => parseLocalOptions(input)).toThrow(expect.objectContaining({ code: 'invalid_input' }));
});
it('rejects duplicate, unknown, missing, extra and foreign-owner arguments', () => {
  const duplicate = args(); duplicate[0] = '--port';
  const unknown = args(); unknown[0] = '--unknown';
  const owner = args(); owner[owner.indexOf('--uid') + 1] = String(process.getuid!() + 1);
  for (const input of [duplicate, unknown, owner, args().slice(0, -1), [...args(), '--extra', '1']]) {
    expect(() => parseLocalOptions(input)).toThrow(expect.objectContaining({ code: 'invalid_input' }));
  }
});
it('prints only fixed success/failure output and removes signal listeners', async () => {
  const parent = await fs.realpath(await fs.mkdtemp('/tmp/beetle-w330-cli-')); roots.push(parent); await fs.chmod(parent, 0o700); await fs.chown(parent, process.getuid!(), process.getgid!());
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true); const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const listeners = process.listenerCount('SIGTERM');
  expect(await runLocalSetupCli(args(join(parent, 'private')))).toBe(0);
  expect(stdout).toHaveBeenCalledWith('local_created_fresh\n');
  expect(await runLocalSetupCli(args(join(parent, 'private')))).toBe(0);
  expect(stdout).toHaveBeenCalledWith('local_unchanged_fresh\n');
  expect(await runLocalSetupCli(['CANARY_SECRET'])).toBe(2); expect(stderr).toHaveBeenCalledWith('invalid_input\n');
  await fs.chmod(join(parent, 'private'), 0o755);
  expect(await runLocalSetupCli(args(join(parent, 'private')))).toBe(1); expect(stderr).toHaveBeenCalledWith('unsafe_root\n');
  expect(process.listenerCount('SIGTERM')).toBe(listeners);
});

async function privateParent(): Promise<string> {
  const parent = await fs.realpath(await fs.mkdtemp('/tmp/beetle-w330-cli-')); roots.push(parent); await fs.chmod(parent, 0o700);
  await fs.chown(parent, process.getuid!(), process.getgid!());
  return parent;
}
/** Records where it ran; 584 ms p99 is the measured 20-IOPS disk that failed startup. */
const slowProbe = (seen: string[]): CommitProbe => async directory => {
  seen.push(directory); await fs.writeFile(join(directory, 'probe.sqlite'), 'synthetic');
  return Array.from({ length: STORAGE_COMMITS }, (_, index) => (index === STORAGE_COMMITS - 1 ? 584 : 97));
};
const identity = (directory: string): string[] => ['check-storage', '--directory', directory, '--uid', String(process.getuid!()), '--gid', String(process.getgid!())];
it('a slow injected probe under data/ warns on standard error and does not fail up', async () => {
  const directory = join(await privateParent(), 'private');
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true); const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const seen: string[] = [];
  expect(await runLocalSetupCli(args(directory), slowProbe(seen))).toBe(0);
  expect(stdout.mock.calls).toEqual([['local_created_fresh\n']]);
  expect(stderr.mock.calls.map(call => call[0]).join('')).toMatch(/^storage_slow p50=97ms p99=584ms commits=30\n/u);
  expect(seen).toHaveLength(1); expect(seen[0]!.startsWith(join(directory, 'data', '.storage-probe-'))).toBe(true);
  expect(await fs.readdir(join(directory, 'data'))).toEqual([]);
});
it('removes a stale probe directory before the exact-name checks, and nothing else', async () => {
  const directory = join(await privateParent(), 'private');
  vi.spyOn(process.stdout, 'write').mockReturnValue(true); const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const quiet: CommitProbe = async () => Array.from({ length: STORAGE_COMMITS }, () => 1);
  expect(await runLocalSetupCli(args(directory), quiet)).toBe(0);
  // A probe killed before its cleanup leaves this in data/.
  const stale = join(directory, 'data', '.storage-probe-Ab12Z9');
  await fs.mkdir(stale, { mode: 0o700 });
  for (const name of ['probe.sqlite', 'probe.sqlite-wal', 'probe.sqlite-shm']) await fs.writeFile(join(stale, name), 'x', { mode: 0o644 });
  expect(await runLocalSetupCli(args(directory), quiet)).toBe(0);
  expect(await fs.readdir(join(directory, 'data'))).toEqual([]);
  // Probe-like names holding anything else, and other names, still require recovery.
  await fs.mkdir(stale, { mode: 0o700 }); await fs.writeFile(join(stale, 'installation.json'), 'keep');
  expect(await runLocalSetupCli(args(directory), quiet)).toBe(1); expect(stderr).toHaveBeenLastCalledWith('recovery_required\n');
  expect(await fs.readFile(join(stale, 'installation.json'), 'utf8')).toBe('keep');
  await fs.rm(stale, { recursive: true }); await fs.mkdir(join(directory, 'data', '.storage-probe-toolong1'), { mode: 0o700 });
  expect(await runLocalSetupCli(args(directory), quiet)).toBe(1); expect(stderr).toHaveBeenLastCalledWith('recovery_required\n');
});
it('parses check-storage exactly', () => {
  const input = identity('/synthetic/local');
  expect(parseCheckStorageOptions(input)).toEqual({ directory: '/synthetic/local', uid: process.getuid!(), gid: process.getgid!() });
  expect(parseCheckStorageOptions(['check-storage', ...input.slice(3), ...input.slice(1, 3)]).directory).toBe('/synthetic/local');
  const foreign = identity('/synthetic/local'); foreign[4] = String(process.getuid!() + 1);
  const duplicate = identity('/synthetic/local'); duplicate[3] = '--directory';
  for (const bad of [['check-storage'], identity('relative'), identity('/synthetic/a:b'), [...identity('/synthetic/local'), '--port', '8080'],
    identity('/synthetic/local').slice(0, -1), foreign, duplicate, ['check-storage', '--port', '1', '--uid', '1', '--gid', '1']])
    expect(() => parseCheckStorageOptions(bad)).toThrow(expect.objectContaining({ code: 'invalid_input' }));
});
it('check-storage prints the Compose result JSON for an existing deployment and exits 0', async () => {
  const directory = join(await privateParent(), 'private');
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true); const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  expect(await runLocalSetupCli(identity(directory))).toBe(1); expect(stderr).toHaveBeenLastCalledWith('io\n');
  expect(await runLocalSetupCli(args(directory), async () => [1])).toBe(0); stdout.mockClear();
  const seen: string[] = [];
  expect(await runLocalSetupCli(identity(directory), slowProbe(seen))).toBe(0);
  expect(JSON.parse(String(stdout.mock.calls[0]![0]))).toEqual({ status: 'storage_checked', commits: 30, p50Ms: 97, p99Ms: 584, targetMs: 100, slow: true });
  expect(seen[0]!.startsWith(join(directory, 'data', '.storage-probe-'))).toBe(true);
  expect(await runLocalSetupCli(identity(directory), async () => { throw new Error('synthetic'); })).toBe(0);
  expect(stdout).toHaveBeenLastCalledWith('{"status":"storage_unmeasured"}\n'); expect(stderr).toHaveBeenLastCalledWith('storage_unmeasured\n');
  expect(await runLocalSetupCli([...identity(directory), '--extra'])).toBe(2);
});
