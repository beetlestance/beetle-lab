import { describe, expect, it } from 'vitest';
import type { ApiClientFailure } from '@beetle/contracts/api';
import { retentionRow } from './model.js';
import { allRows, buildPatch } from './patch.js';
import { refusalSummary, refusedRows, rowForPath } from './refusal.js';
import { orgScope, settings } from './test-fixtures.js';
import { bytesBound, displayUnit, rangeText, toUnit, units } from './units.js';

const MIB = 1_048_576;

describe('range text', () => {
  it('names a 1 byte minimum in bytes, never in exponent notation', () => {
    const unit = displayUnit(512 * MIB, units.gigabytes);
    expect(unit.label).toBe('MiB');
    expect(rangeText(1, 512 * MIB, unit)).toBe('Must be from 1 byte to 512 MiB. That is the range allowed here.');
  });
  it('puts each byte bound in the largest unit it is whole in', () => {
    expect(bytesBound(0)).toBe('0 bytes');
    expect(bytesBound(3)).toBe('3 bytes');
    expect(bytesBound(1024)).toBe('1 KiB');
    expect(bytesBound(2_000_000)).toBe('2 MB');
    expect(bytesBound(2_000_000_000)).toBe('2 GB');
    expect(bytesBound(1_073_741_824)).toBe('1 GiB');
  });
  it('says whole number for whole units and keeps decimal units as they are', () => {
    expect(rangeText(1, 120, units.procs)).toBe('Must be a whole number from 1 to 120 procs. That is the range allowed here.');
    expect(rangeText(1, 2000, units.cpus)).toBe('Must be from 0.001 to 2 CPUs. That is the range allowed here.');
  });
  it('never shows a value in exponent notation', () => {
    expect(toUnit(1, { label: 'MiB', factor: MIB })).toBe('0.000000953674');
    expect(toUnit(1, units.gigabytes)).toBe('0.000000001');
    expect(toUnit(1, units.minutes)).toBe('0.0000166667');
    expect(toUnit(1500, units.cpus)).toBe('1.5');
  });
});

describe('refused save placement', () => {
  const failure = (fields: { path: string; code: 'range' | 'type' }[]): ApiClientFailure => ({
    kind: 'protocol',
    status: 422,
    protocol: { code: 'invalid_value', message: 'Invalid value', retryable: false, requestId: '00000000-0000-4000-8000-000000000001', fields },
  });
  it('maps settings PATCH field paths to rows', () => {
    expect(rowForPath('/patch/runDefaults/budget/timeoutMs')).toBe('budget.timeoutMs');
    expect(rowForPath('/runDefaults/engineProfile')).toBe('engineProfile');
    expect(rowForPath('/patch/perRunCeilings/pids')).toBe('ceiling.pids');
    expect(rowForPath('/patch/pool/concurrency')).toBe('pool.concurrency');
    expect(rowForPath('/patch/retention/ageDays')).toBe('retention.ageDays');
    expect(rowForPath('/expectedVersion')).toBeUndefined();
  });
  it('places named fields on their rows and summarises them in the board’s words', () => {
    const draft = { 'budget.timeoutMs': { kind: 'set', text: '300' }, 'budget.pids': { kind: 'set', text: '5' } } as const;
    const refused = refusedRows(failure([{ path: '/patch/runDefaults/budget/timeoutMs', code: 'range' }]), draft);
    expect(refused).toEqual([{ id: 'budget.timeoutMs', range: true }]);
    expect(refusalSummary(refused, allRows(settings(orgScope)))).toBe(
      'Couldn’t save: Longest run allowed is outside the allowed range. Nothing was changed.',
    );
  });
  it('places an unnamed refusal only when one value was sent', () => {
    expect(refusedRows(failure([]), { 'budget.pids': { kind: 'set', text: '5' } })).toEqual([{ id: 'budget.pids', range: false }]);
    expect(refusedRows(failure([]), { 'budget.pids': { kind: 'set', text: '5' }, 'budget.cpuMillis': { kind: 'inherit' } })).toEqual([]);
  });
});

describe('limits set elsewhere', () => {
  const memory = (data: ReturnType<typeof settings>, id: string) => allRows(data).get(id)!;
  it('names the installation ceiling as the maximum of a budget row and links to it', () => {
    const data = settings(orgScope);
    data.effective.runDefaults.budget.outputBytes = { value: 256 * MIB, source: orgScope, allowedRange: { minimum: 1, maximum: 512 * MIB } };
    const built = buildPatch(data, { 'budget.outputBytes': { kind: 'set', text: '600' } });
    expect(built.errors['budget.outputBytes']).toBe('Must be from 1 byte to 512 MiB, the installation’s most output per run.');
    expect(built.raise['budget.outputBytes']).toEqual({ label: 'Raise it in Installation settings.', href: '/settings?view=capacity#setting-ceiling-outputBytes' });
    expect(memory(data, 'budget.outputBytes').unit?.label).toBe('MiB');
  });
  it('names the shared pool as the maximum of a pooled ceiling', () => {
    const built = buildPatch(settings(), { 'ceiling.outputBytes': { kind: 'set', text: '0.000005' } });
    expect(built.errors['ceiling.outputBytes']).toBe('Must be from 1 byte to 4 KiB, the shared pool’s output.');
    expect(built.raise['ceiling.outputBytes']?.label).toBe('Raise it in Shared capacity.');
  });
  it('hides per-run CPU and memory and offers the organization capacity within the pool', () => {
    const data = settings(orgScope);
    data.effective.capacity = {
      cpuMillis: { value: 2000, source: { kind: 'installation' }, allowedRange: { minimum: 1, maximum: 2000 } },
      memoryBytes: { value: 4096, source: { kind: 'installation' }, allowedRange: { minimum: 1, maximum: 4096 } },
    };
    const ids = [...allRows(data).keys()];
    expect(ids).toContain('capacity.cpuMillis');
    expect(ids).not.toContain('budget.cpuMillis');
    expect(ids).not.toContain('budget.memoryBytes');
    expect(buildPatch(data, { 'capacity.cpuMillis': { kind: 'set', text: '1.5' } }).patch).toEqual({ capacity: { cpuMillis: 1500 } });
    const over = buildPatch(data, { 'capacity.cpuMillis': { kind: 'set', text: '3' } });
    expect(over.errors['capacity.cpuMillis']).toBe('Must be from 0.001 to 2 CPUs, the shared pool’s CPU.');
    expect(allRows(settings()).has('capacity.cpuMillis')).toBe(false);
  });
  it('accepts a ceiling and a default raised together with the pool', () => {
    const built = buildPatch(settings(), {
      'pool.outputBytes': { kind: 'set', text: '0.00001' },
      'ceiling.outputBytes': { kind: 'set', text: '0.000009' },
      'budget.outputBytes': { kind: 'set', text: '0.000008' },
    });
    expect(built.errors).toEqual({});
    expect(built.patch).toMatchObject({ pool: { outputBytes: 10_000 }, perRunCeilings: { outputBytes: 9000 }, runDefaults: { budget: { outputBytes: 8000 } } });
  });
});

describe('retention row', () => {
  it('offers Turn off only while an age rule is on', () => {
    const data = settings(orgScope);
    expect(retentionRow(data).canTurnOff).toBe(false);
    data.effective.retention = { value: { mode: 'enabled', ageDays: 90 }, source: orgScope };
    expect(retentionRow(data)).toMatchObject({ text: '90', origin: 'Set here', canTurnOff: true, canInherit: true });
  });
});
