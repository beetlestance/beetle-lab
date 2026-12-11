// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ApiContext } from '../../app/api.js';
import { createQueryClient } from '../../app/queries.js';
import { folder } from '../../app/test-fixtures.js';
import { InputStatus } from './InputStatus.js';
import { ids, input, json, testClient } from './test-fixtures.js';

afterEach(cleanup);

function show(record: ReturnType<typeof input>) {
  const api = testClient((request) =>
    request.path.includes('/folders')
      ? json({ scope: folder().scope, items: [folder()], nextCursor: null })
      : json(record),
  );
  render(
    <ApiContext.Provider value={api.client}>
      <QueryClientProvider client={createQueryClient()}>
        <InputStatus
          params={{ organizationId: ids.a, workspaceId: ids.workspace, inputId: record.id }}
          workspaceName="Same workspace"
          rootFolderId={ids.root}
          close={() => undefined}
        />
      </QueryClientProvider>
    </ApiContext.Provider>,
  );
  return api;
}

it('names a nested folder by its path under the workspace', async () => {
  show(input({ folderId: ids.folder, state: 'published', offset: 64, rowCount: 3, columnCount: 2 }));
  const file = await screen.findByRole('region', { name: 'File' });
  expect(await within(file).findByText('Same workspace / Services / Same folder')).toBeVisible();
  expect(within(file).getByText('3 rows · 2 columns')).toBeVisible();
  expect(within(file).getByText('aaaaaa…aaaa')).toBeInTheDocument();
});

it('names the workspace root without reading folders', async () => {
  const api = show(input({ state: 'published', offset: 64 }));
  const file = await screen.findByRole('region', { name: 'File' });
  expect(within(file).getByText('Same workspace')).toBeVisible();
  expect(api.records.some((request) => request.path.includes('/folders'))).toBe(false);
});
