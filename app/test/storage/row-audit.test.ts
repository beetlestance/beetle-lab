import { expect, it } from 'vitest';
import { captureExportResource } from '../../src/adapters/outbound/sqlite/export-jobs/resources.js';
import { captureHeader } from '../../src/adapters/outbound/sqlite/retention-selection/rows.js';
import { uuid } from './fixture.js';

const resource = {
  purpose: 'standalone_export', queue_order: 3, profile_alias: 'k6-offline', registry_digest: 'd'.repeat(64),
  cpu_millis: 500, memory_bytes: 268435456, pids: 64, timeout_ms: 60000, output_bytes: 1048576, staging_bytes: 0,
  storage_bytes: 2097152, mode: 'isolated',
};
it('checks export job resource cells before admission reads them', () => {
  expect(captureExportResource(resource)).toEqual(resource);
  for (const amendment of [
    { queue_order: 0 }, { queue_order: '3' }, { mode: 'shared' }, { memory_bytes: -1 }, { storage_bytes: 1.5 },
    { registry_digest: 'x' }, { profile_alias: '' }, { purpose: 'performance' },
  ])
    expect(() => captureExportResource({ ...resource, ...amendment })).toThrow(/unavailable/);
});

const header = { id: uuid(9), version: 2, state: 'finished', outcome: 'passed', requested_at: '2026-12-10T05:00:00.000Z' };
it('checks retention run headers before ordering or comparing them', () => {
  expect(captureHeader(header)).toEqual(header);
  for (const amendment of [
    { id: 'invalid' }, { version: 0 }, { state: 'gone' }, { outcome: 'unknown' }, { requested_at: 'yesterday' },
  ])
    expect(() => captureHeader({ ...header, ...amendment })).toThrow(/unavailable/);
});
