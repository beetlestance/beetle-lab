import { describe, expect, it } from 'vitest';
import {
  metadataCheck,
  spaceCheck,
  upgradeSpaceRequired,
  UPGRADE_SPACE_MARGIN_MIN_BYTES,
} from '../../src/domain/upgrade-checks/index.js';

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

describe('upgrade free-space margin (decision 071)', () => {
  it('adds at least 256 MiB to a small copy', () => {
    expect(upgradeSpaceRequired(0)).toBe(UPGRADE_SPACE_MARGIN_MIN_BYTES);
    expect(upgradeSpaceRequired(10 * MiB)).toBe(266 * MiB);
  });
  it('adds 10 % of a large copy, rounded up', () => {
    expect(upgradeSpaceRequired(10 * GiB)).toBe(11 * GiB);
    expect(upgradeSpaceRequired(10 * GiB + 1)).toBe(10 * GiB + 1 + Math.ceil((10 * GiB + 1) / 10));
  });
  it('rejects a negative or fractional size', () => {
    expect(() => upgradeSpaceRequired(-1)).toThrow(RangeError);
    expect(() => upgradeSpaceRequired(1.5)).toThrow(RangeError);
  });
});

describe('spaceCheck', () => {
  it('passes at exactly the required bytes', () => {
    expect(spaceCheck(10 * GiB, 11 * GiB)).toEqual({ outcome: 'pass', code: null, requiredBytes: 11 * GiB });
  });
  it('refuses insufficient_space one byte short', () => {
    expect(spaceCheck(10 * GiB, 11 * GiB - 1)).toEqual({
      outcome: 'refused',
      code: 'insufficient_space',
      requiredBytes: 11 * GiB,
    });
  });
  it('never passes unknown free space', () => {
    expect(spaceCheck(0, null)).toEqual({ outcome: 'unknown', code: null, requiredBytes: 256 * MiB });
  });
});

describe('metadataCheck', () => {
  it('rolls back automatically from the sealed copy or a schema copy', () => {
    expect(metadataCheck('sealed_copy')).toEqual({ outcome: 'pass', path: 'sealed_copy', rollback: 'automatic' });
    expect(metadataCheck('schema_copy')).toEqual({ outcome: 'pass', path: 'schema_copy', rollback: 'automatic' });
  });
  it('names the operator backup for an in-place migration, without refusing', () => {
    expect(metadataCheck('in_place')).toEqual({ outcome: 'pass', path: 'in_place', rollback: 'operator_backup' });
  });
  it('stays unknown when the store could not be asked', () => {
    expect(metadataCheck(null)).toEqual({ outcome: 'unknown', path: null, rollback: null });
  });
});
