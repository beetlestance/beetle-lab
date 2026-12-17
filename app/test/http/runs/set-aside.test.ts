import { expect, it, vi } from 'vitest';
import { encodeJson } from '@beetle/contracts';
import { apiSchemas } from '@beetle/contracts/api';
import type { Run } from '@beetle/contracts/api';
import { otherId, runValue } from '../../application/runs/fixture.js';
import { createApiServer } from '../../../src/adapters/inbound/http/api-errors.js';
import { configureSchemaCompilers } from '../../../src/adapters/inbound/http/schema-compilers.js';
import { registerRunRoutes } from '../../../src/adapters/inbound/http/runs/index.js';
import { classifyMetadataError, explainMetadataError } from '../../../src/bootstrap/metadata-errors.js';
import { StorageError } from '../../../src/adapters/outbound/sqlite/index.js';

/** Decision 064: the Run view carries the closed set-aside value; the refusal is a plain conflict. */
async function read(run: Run) {
  const server = createApiServer({ classify: classifyMetadataError, explain: explainMetadataError });
  configureSchemaCompilers(server, { schemas: apiSchemas, encodeJson });
  registerRunRoutes(server, {
    store: { execute: vi.fn(), cancel: vi.fn(), setNote: vi.fn(), pin: vi.fn(), retry: vi.fn() },
    reader: { getRun: vi.fn(async () => run), listRuns: vi.fn() },
    newId: () => otherId,
    now: () => '2026-12-18T04:00:00.000Z',
    digest: () => 'a'.repeat(64),
    authorize: async () => undefined,
  });
  try {
    const { organizationId, workspaceId } = run.scope;
    return await server.inject({ method: 'GET', url: `/api/v2/organizations/${organizationId}/workspaces/${workspaceId}/runs/${run.id}` });
  } finally {
    await server.close();
  }
}

it('shows the set-aside reason, lane and time on the Run view', async () => {
  const setAside = { reason: 'output_mismatch', lane: 'retirement', setAsideAt: '2026-12-18T04:00:00.000Z' } as const;
  const response = await read({ ...runValue(), setAside });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({ setAside });
});

it('refuses an open reason outside the closed set instead of serving it', async () => {
  const setAside = { reason: 'disk_error', lane: 'retirement', setAsideAt: '2026-12-18T04:00:00.000Z' };
  const response = await read({ ...runValue(), setAside } as unknown as Run);
  expect(response.statusCode).toBe(500);
});

it('maps a set-aside refusal to a non-retryable conflict, not a storage failure', () => {
  expect(classifyMetadataError(new StorageError('attempt_set_aside'))).toBe('conflict');
  expect(explainMetadataError(new StorageError('attempt_set_aside'))).toBeUndefined();
});
