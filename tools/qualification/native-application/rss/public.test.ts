import {expect, it} from 'vitest';
import {publicRssFacts} from './public.js';
const roles = ['frontend', 'backend', 'agent'];
function fixture() {
 const rssPoints = ['idle', 'loaded', 'post-idle'].flatMap((phase, index) => [1, 2].map(offset => ({phase, at: index * 3 + offset,
 peers: roles.map(role => ({role, processes: 1, summedRssBytes: 2048, largestProcessRssBytes: 2048, pid: 'PRIVATE_CANARY'})), private: 'PRIVATE_CANARY'})));
 const processRss = ['idle', 'loaded', 'post-idle'].flatMap(phase => roles.map(role => ({phase, role, samples: 2, peakSummedRssBytes: 2048,
 peakLargestProcessRssBytes: 2048, peakProcesses: 1, ceilingBytes: role === 'frontend' ? 67108864 : 268435456})));
 return {rssPoints, processRss};
}
it('projects only independently recomputed fixed RSS facts', () => {
 const output = publicRssFacts(fixture()); expect(output).toHaveLength(9); expect(JSON.stringify(output)).not.toContain('PRIVATE_CANARY');
});
it('rejects forged summaries, duplicate peers, reordered or missing observations', () => {
 const wrong = fixture(); wrong.processRss[0]!.peakSummedRssBytes = 1; expect(() => publicRssFacts(wrong)).toThrow();
 const duplicate = fixture(); duplicate.rssPoints[0]!.peers[1]!.role = 'frontend'; expect(() => publicRssFacts(duplicate)).toThrow();
 const old = fixture(); old.rssPoints[1]!.at = 0; expect(() => publicRssFacts(old)).toThrow();
 expect(() => publicRssFacts({...fixture(), rssPoints: []})).toThrow();
});
function withBackend(processes: number, summed: number, largest: number) {
 const value = fixture();
 for (const point of value.rssPoints) Object.assign(point.peers[1]!, {processes, summedRssBytes: summed, largestProcessRssBytes: largest});
 for (const row of value.processRss) if (row.role === 'backend') Object.assign(row, {peakSummedRssBytes: summed, peakLargestProcessRssBytes: largest, peakProcesses: processes});
 return value;
}
it('publishes summed RSS above the peer ceiling (shared pages counted per process) but holds the largest process to it', () => {
 const mib = 1048576;
 // 2.x hosted backend: summed about 1.9x cgroup usage, above the 256 MiB ceiling, largest process well under it.
 expect(publicRssFacts(withBackend(6, 480 * mib, 180 * mib)).find(row => row.role === 'backend' && row.phase === 'idle')?.peakSummedRssBytes).toBe(480 * mib);
 expect(() => publicRssFacts(withBackend(6, 480 * mib, 257 * mib))).toThrow('Largest process RSS exceeds the peer memory ceiling');
 // The wire bound (128 processes x 256 MiB) and summed <= processes x largest still refuse impossible values.
 expect(() => publicRssFacts(withBackend(128, 128 * 256 * mib + 1024, 256 * mib))).toThrow();
 expect(() => publicRssFacts(withBackend(2, 400 * mib, 180 * mib))).toThrow();
});
