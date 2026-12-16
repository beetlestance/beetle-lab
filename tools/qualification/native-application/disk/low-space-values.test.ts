import { describe, expect, it } from 'vitest';
import { expectedTier, fillerResult, lowSpace, refusedForSpace, tierViewMatches } from './low-space-values.js';

const MiB = 1_048_576;
describe('low-space values (decision 053)', () => {
  it('keeps the tiers apart and the fill targets inside them', () => {
    expect(lowSpace.floorBytes).toBe(256 * MiB);
    expect(expectedTier(lowSpace.reserveTargetBytes)).toBe('reserve');
    expect(expectedTier(lowSpace.floorTargetBytes)).toBe('floor');
    expect(expectedTier(384 * MiB)).toBe('reserve');
    expect(expectedTier(384 * MiB + 1)).toBeNull();
    expect(expectedTier(256 * MiB)).toBe('floor');
    // With no pool reserve the tiers would collapse into one line at the floor.
    expect(expectedTier(256 * MiB + 1, 0)).toBeNull();
    expect(lowSpace.reserveTargetBytes - lowSpace.floorBytes).toBeGreaterThanOrEqual(32 * MiB);
    expect(lowSpace.reserveBytes + lowSpace.floorBytes - lowSpace.reserveTargetBytes).toBeGreaterThanOrEqual(32 * MiB);
  });

  it('expects storage_low everywhere inside a tier and the agent reason with room, /healthz 200 throughout', () => {
    const low = {
      storageLow: 'floor' as const,
      capacityReason: 'storage_low',
      readyStatus: 503,
      readyReason: 'storage_low',
      healthStatus: 200,
    };
    expect(tierViewMatches(low, 'floor')).toBe(true);
    expect(tierViewMatches(low, 'reserve')).toBe(false);
    expect(tierViewMatches({ ...low, healthStatus: 503 }, 'floor')).toBe(false);
    const roomy = {
      storageLow: null,
      capacityReason: 'agent_unavailable',
      readyStatus: 200,
      readyReason: null,
      healthStatus: 200,
    };
    expect(tierViewMatches(roomy, null)).toBe(true);
    expect(tierViewMatches({ ...roomy, capacityReason: 'storage_low' }, null)).toBe(false);
  });

  it('counts only the retryable capacity refusal as refused for space, and parses filler output strictly', () => {
    expect(refusedForSpace({ status: 503, code: 'capacity_unavailable' })).toBe(true);
    expect(refusedForSpace({ status: 503, code: 'storage_stalled' })).toBe(false);
    expect(fillerResult('{"writtenBytes":1,"availableBytes":5}')).toEqual({ availableBytes: 5 });
    expect(() => fillerResult('{"availableBytes":-1}')).toThrow();
    expect(() => fillerResult('{}')).toThrow();
  });
});
