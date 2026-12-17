import { expect, it } from 'vitest';
import { BOUND_SOURCE_MINIMUM, boundSourceRelease, comparePlain } from './source-release.js';

it('orders plain releases numerically, not as text', () => {
  expect(comparePlain('2.10.0', '2.9.9')).toBe(1);
  expect(comparePlain('2.4.0', '3.0.0')).toBe(-1);
  expect(comparePlain('3.0.0', '3.0.0')).toBe(0);
  expect(() => comparePlain('3.0.0-rc.1', '3.0.0')).toThrow(/plain/u);
});

it('admits a source from the store first binding release up to the candidate', () => {
  expect(BOUND_SOURCE_MINIMUM).toEqual({ s3: '2.3.0', postgres: '3.0.0' });
  expect(boundSourceRelease('2.3.0', 's3', '3.1.0')).toBe('2.3.0');
  expect(boundSourceRelease('2.4.0', 's3', '3.1.0')).toBe('2.4.0');
  expect(boundSourceRelease('3.0.0', 'postgres', '3.0.1')).toBe('3.0.0');
  // The candidate may still carry the source version until its own bump: equal is an upgrade.
  expect(boundSourceRelease('3.0.0', 'postgres', '3.0.0')).toBe('3.0.0');
});

it('fails, never skips, a source that cannot bind the store or is newer than the candidate', () => {
  expect(() => boundSourceRelease('2.2.1', 's3', '3.1.0')).toThrow(/cannot create an installation bound to s3/u);
  expect(() => boundSourceRelease('2.4.0', 'postgres', '3.1.0')).toThrow(/bound to postgres \(first: 3\.0\.0\)/u);
  expect(() => boundSourceRelease('3.2.0', 's3', '3.1.0')).toThrow(/newer than the candidate/u);
  expect(() => boundSourceRelease(undefined, 's3', '3.1.0')).toThrow(/BEETLE_BOUND_SOURCE_RELEASE/u);
  expect(() => boundSourceRelease('v3.0.0', 's3', '3.1.0')).toThrow(/plain/u);
  expect(() => boundSourceRelease('3.0.0', 's3', 'main')).toThrow(/candidate version/u);
});
