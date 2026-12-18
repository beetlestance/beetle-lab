import { expect, it } from 'vitest';
import type { ApiClientResult, LiveMetricSnapshot } from '@beetle/contracts/api';
import data from '../../../../contracts/fixtures/api/valid/live-metric-snapshot.json' with { type: 'json' };
import { tallyLiveReply } from './observe.js';
import type { LiveTally } from './observe.js';
const base = data as LiveMetricSnapshot;
const window = (sequence: number, final?: true): ApiClientResult<LiveMetricSnapshot> => ({
  ok: true,
  value: {
    ...structuredClone(base),
    publishedSequence: sequence,
    sourceSequence: sequence,
    coalescedWindows: 0,
    ...(final ? { final } : {}),
  },
});
const refused = (status: number): ApiClientResult<LiveMetricSnapshot> =>
  ({ ok: false, error: { kind: 'protocol', status } }) as ApiClientResult<LiveMetricSnapshot>;
const tally = (): LiveTally => ({ frames: 0, unavailable: 0, finals: 0, early: 0, late: 0 });
it('counts a final-frame 200 as a successful read, not as unavailable (decision 048)', () => {
  const reader = tally();
  tallyLiveReply(reader, window(1));
  tallyLiveReply(reader, window(2));
  tallyLiveReply(reader, window(2, true));
  tallyLiveReply(reader, window(2, true));
  expect(reader).toMatchObject({ frames: 2, unavailable: 0, finals: 2 });
});
it('still counts a real 503 or 429 as unavailable, before or after the final frame', () => {
  const reader = tally();
  tallyLiveReply(reader, window(1));
  tallyLiveReply(reader, refused(503));
  tallyLiveReply(reader, window(1, true));
  tallyLiveReply(reader, refused(429));
  expect(reader).toMatchObject({ frames: 1, unavailable: 2, finals: 1, early: 0, late: 1 });
  expect(() => tallyLiveReply(reader, refused(500))).toThrow();
});
it('splits unavailable reads into before the first frame, between frames and after the final frame', () => {
  const reader = tally();
  tallyLiveReply(reader, refused(503));
  tallyLiveReply(reader, refused(503));
  tallyLiveReply(reader, window(1));
  tallyLiveReply(reader, refused(429));
  tallyLiveReply(reader, window(2, true));
  tallyLiveReply(reader, refused(503));
  expect(reader).toMatchObject({ unavailable: 4, early: 2, late: 1 });
});
it('counts a final frame that carries a newer window as a new frame', () => {
  const reader = tally();
  tallyLiveReply(reader, window(1));
  tallyLiveReply(reader, window(3, true));
  expect(reader).toMatchObject({ frames: 2, finals: 1 });
});
it('refuses a live frame, or a different final window, after a final frame', () => {
  const live = tally();
  tallyLiveReply(live, window(2, true));
  expect(() => tallyLiveReply(live, window(3))).toThrow('Live frame after final');
  const moved = tally();
  tallyLiveReply(moved, window(2, true));
  expect(() => tallyLiveReply(moved, window(3, true))).toThrow('Live frame after final');
});
