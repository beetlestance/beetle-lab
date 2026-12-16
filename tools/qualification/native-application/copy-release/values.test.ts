import { describe, expect, it } from 'vitest';
import {
  allReleased,
  acceptNoOutputWait,
  acceptReleased,
  acceptSettledOnce,
  copyReleaseFact,
  releaseAtKill,
} from './values.js';

const attemptId = '00000000-0000-4000-8000-000000000057';
const row = (overrides: Record<string, unknown> = {}) => ({
  attemptId,
  releaseTable: true,
  releaseStates: ['cleaned'],
  backendTombstones: 0,
  cleanupReceipts: 1,
  holds: 1,
  agentTombstones: 0,
  ...overrides,
});

describe('copy-release facts', () => {
  it('captures a closed offline row and refuses anything else', () => {
    expect(copyReleaseFact(row())).toMatchObject({ attemptId, releaseStates: ['cleaned'] });
    expect(() => copyReleaseFact({ ...row(), extra: 1 })).toThrow();
    expect(() => copyReleaseFact(row({ attemptId: 'x' }))).toThrow();
    expect(() => copyReleaseFact(row({ releaseStates: ['cleaned', 'cleaned'] }))).toThrow();
    expect(() => copyReleaseFact(row({ releaseStates: ['other'] }))).toThrow();
    expect(() => copyReleaseFact(row({ holds: -1 }))).toThrow();
  });
  it('accepts a released, undeleted Run only when cleaned, receipted and still held', () => {
    expect(() => acceptReleased(copyReleaseFact(row()))).not.toThrow();
    for (const bad of [
      { releaseStates: ['pending'] },
      { releaseStates: [] },
      { releaseTable: false, releaseStates: [] },
      { cleanupReceipts: 0 },
      { holds: 0 },
      { backendTombstones: 1 },
    ])
      expect(() => acceptReleased(copyReleaseFact(row(bad)))).toThrow();
  });
  it('ends the settle loop only when every release is cleaned', () => {
    expect(allReleased([copyReleaseFact(row()), copyReleaseFact(row())])).toBe(true);
    expect(allReleased([copyReleaseFact(row()), copyReleaseFact(row({ releaseStates: ['pending'] }))])).toBe(false);
    expect(allReleased([copyReleaseFact(row({ releaseTable: false, releaseStates: [] }))])).toBe(false);
    expect(allReleased([])).toBe(false);
  });
  it('names what the agent kill interrupted', () => {
    expect(releaseAtKill(copyReleaseFact(row({ releaseStates: ['pending'], cleanupReceipts: 0 })))).toBe('pending');
    expect(releaseAtKill(copyReleaseFact(row()))).toBe('cleaned');
    expect(releaseAtKill(copyReleaseFact(row({ releaseStates: [] })))).toBe('absent');
  });
  it('accepts a deletion after release only when it settled exactly once on both sides', () => {
    const settled = { releaseStates: [], backendTombstones: 1, agentTombstones: 1, holds: 0, cleanupReceipts: 0 };
    expect(() => acceptSettledOnce(copyReleaseFact(row(settled)))).not.toThrow();
    for (const bad of [{ releaseStates: ['cleaned'] }, { backendTombstones: 0 }, { agentTombstones: 2 }, { holds: 1 }])
      expect(() => acceptSettledOnce(copyReleaseFact(row({ ...settled, ...bad })))).toThrow();
  });
  it('refuses any run that waited on agent output space', () => {
    expect(() =>
      acceptNoOutputWait([
        { waiting: 'not_waiting', capacityBlockReason: null },
        { waiting: 'backend_queue', capacityBlockReason: 'output_unavailable' },
      ]),
    ).not.toThrow();
    expect(() =>
      acceptNoOutputWait([{ waiting: 'agent_admission', capacityBlockReason: 'output_unavailable' }]),
    ).toThrow();
  });
});
