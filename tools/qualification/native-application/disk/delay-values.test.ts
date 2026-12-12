import {expect, it} from 'vitest';
import {delayTable, fsyncSummary, profileVerdict, startedProject} from './delay-values.js';

it('delays the whole owned loop device and refuses anything else', () => {
 expect(delayTable('8388608', '/dev/loop3', 15)).toBe('0 8388608 delay /dev/loop3 0 15');
 for (const [sectors, loop, ms] of [['0', '/dev/loop3', 15], ['8', '/dev/sda', 15], ['8', '/dev/loop3', 0], ['8', '/dev/loop3', 101],
  ['8; rm', '/dev/loop3', 15]] as const) expect(() => delayTable(sectors, loop, ms)).toThrow();
});
it('summarises fsync samples as closed whole milliseconds', () => {
 expect(fsyncSummary([31.4, 15.2, 16.6, 90.9])).toEqual({samples: 4, p50Ms: 31, maxMs: 91});
 expect(() => fsyncSummary([])).toThrow(); expect(() => fsyncSummary([Number.NaN])).toThrow();
});
it('passes only a really slow device on which both unchanged profiles exited 0', () => {
 const slow = {samples: 16, p50Ms: 31, maxMs: 40};
 expect(profileVerdict({delayMs: 15, fsyncBefore: slow, freshExit: 0, upgradeExit: 0})).toBe('passed');
 expect(profileVerdict({delayMs: 15, fsyncBefore: {...slow, p50Ms: 2}, freshExit: 0, upgradeExit: 0})).toBe('failed');
 expect(profileVerdict({delayMs: 15, fsyncBefore: slow, freshExit: 1, upgradeExit: 0})).toBe('failed');
 expect(profileVerdict({delayMs: 15, fsyncBefore: slow, freshExit: 0, upgradeExit: null})).toBe('failed');
});
it('reads only an owned qualification project from a started line', () => {
 expect(startedProject('{"state":"started","root":"/r","project":"beetle-qual-0a1b2c3d","origin":"http://127.0.0.1:1"}')).toBe('beetle-qual-0a1b2c3d');
 for (const line of ['{"state":"started","project":"beetle-lab"}', '{"state":"started"', '{"status":"passed"}', ''])
  expect(startedProject(line)).toBeUndefined();
});
