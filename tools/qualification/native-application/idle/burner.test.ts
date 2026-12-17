import {expect, it} from 'vitest';
import {BURNER_LIFETIME_MS, burnedCpus, burnerArguments} from './burner.js';
const input = {image: 'sha256:' + 'a'.repeat(64), installation: 'b'.repeat(8) + '-1111-2222-3333-' + 'c'.repeat(12), name: 'beetle-qual-1234abcd-idle-burner'};
function flag(argv: string[], name: string) {const index = argv.indexOf(name); expect(index).toBeGreaterThan(-1); return argv[index + 1];}
it('burns half the daemon CPUs, at least one, so the share is at least 50% against the 25% threshold', () => {
 expect([1, 2, 3, 4, 8].map(burnedCpus)).toEqual([1, 1, 2, 2, 4]);
 for (const cpus of [1, 2, 3, 4, 8, 64]) expect(burnedCpus(cpus) / cpus).toBeGreaterThanOrEqual(0.5);
 for (const invalid of [0, -1, 1.5, Number.NaN, 257]) expect(() => burnedCpus(invalid)).toThrow();
});
it('bounds the burner: no pull or network, read-only, no capabilities, CPU/memory/PID limits and a self-exit', () => {
 const {workers, argv} = burnerArguments({...input, daemonCpus: 4});
 expect(workers).toBe(2);
 expect(argv.slice(0, 2)).toEqual(['run', '--detach']);
 expect(flag(argv, '--pull')).toBe('never'); expect(flag(argv, '--network')).toBe('none');
 expect(argv).toContain('--read-only'); expect(flag(argv, '--cap-drop')).toBe('ALL');
 expect(flag(argv, '--security-opt')).toBe('no-new-privileges:true'); expect(flag(argv, '--user')).toBe('1000:1000');
 expect(flag(argv, '--cpus')).toBe('2'); expect(flag(argv, '--memory')).toBe('64m'); expect(flag(argv, '--memory-swap')).toBe('64m');
 expect(flag(argv, '--pids-limit')).toBe('64'); expect(argv).not.toContain('--privileged');
 expect(argv).toContain(`dev.beetle.qualification=${input.installation}`);
 expect(argv.slice(-2)).toEqual(['2', String(BURNER_LIFETIME_MS)]);
 expect(BURNER_LIFETIME_MS).toBeLessThanOrEqual(600000);
});
it('refuses unsafe names, images and installation labels before any Docker effect', () => {
 for (const patch of [{image: '-v /:/host'}, {installation: 'x,role=other'}, {name: 'Bad Name'}, {daemonCpus: 0}])
  expect(() => burnerArguments({...input, daemonCpus: 4, ...patch})).toThrow();
});
