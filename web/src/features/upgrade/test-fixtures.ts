import type { UpgradeStatus } from '@beetle/contracts/api';

/**
 * One upgrade status for every upgrade test: a fenced operation with some unfinished work
 * and room for the backup. Tests override only what they are about, so a new required
 * field is added here once.
 */
export function upgradeStatus(overrides: Partial<UpgradeStatus> = {}): UpgradeStatus {
  return {
    scope: { kind: 'installation' },
    generatedAt: '2026-11-18T10:00:00.000Z',
    release: { name: '2.0.0', metadataSchema: 42 },
    releases: { floor: '1.9.0' },
    phase: 'fenced',
    operationId: '00000000-0000-4000-8000-0000000000a1',
    unfinished: { runs: 1, exports: 0, uploads: 0, removals: 2 },
    backup: { atLeastBytes: 3_000_000_000, freeBytes: { status: 'measured', value: 50_000_000_000 } },
    host: null,
    ...overrides,
  };
}
