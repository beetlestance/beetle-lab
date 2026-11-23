// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { validateApi } from '@beetle/contracts/api';
import type { InputRecord } from '@beetle/contracts/api';
import { ApiContext, InputTransferContext } from '../../app/api.js';
import { createQueryClient } from '../../app/queries.js';
import { folder, ids, json, testClient, transfers, workspace } from '../input-upload/test-fixtures.js';
import { AddSampleFile } from './index.js';
import type { ListedInput } from './index.js';
import { freeName, samples } from './samples.js';

afterEach(cleanup);

const inRoot = (...names: string[]): ListedInput[] => names.map((name) => ({ name, folderId: ids.root }));

function mount(inputs: ListedInput[], complete = true) {
  let record: InputRecord | undefined;
  const api = testClient((request) => {
    if (request.method === 'GET' && /\/folders(\?|$)/.test(request.path))
      return json({ scope: folder().scope, items: [folder()], nextCursor: null });
    if (request.method === 'POST' && request.path.endsWith('/inputs')) {
      const body = validateApi('CreateInputRequest', request.body);
      if (!body.ok) throw new Error('Invalid synthetic create');
      record = {
        id: ids.folder,
        scope: body.value.scope,
        folderId: body.value.folderId ?? ids.root,
        name: body.value.name,
        sha256: body.value.sha256,
        bytes: body.value.bytes,
        offset: 0,
        version: 1,
        state: 'staging',
        reason: null,
      };
      return json(record, 201);
    }
    if (request.path.endsWith('/seal')) {
      record = { ...record!, state: 'published', version: record!.version + 2 };
      return json(
        {
          id: ids.folder,
          scope: record.scope,
          requestId: request.body?.requestId,
          operation: 'seal',
          acceptedVersion: Number(request.body?.expectedVersion) + 1,
        },
        202,
      );
    }
    return json(record);
  });
  const transfer = transfers();
  transfer.prepare.mockImplementation(async ({ file }) => ({
    ok: true,
    value: { sha256: 'a'.repeat(64), content: new Uint8Array(file.size) },
  }));
  transfer.append.mockImplementation(async ({ record: current, chunk }) => {
    record = { ...current, offset: current.offset + chunk.length, version: current.version + 1 };
    return { ok: true, value: record };
  });
  const onClose = vi.fn();
  render(
    <ApiContext.Provider value={api.client}>
      <InputTransferContext.Provider value={transfer}>
        <QueryClientProvider client={createQueryClient()}>
          <AddSampleFile workspace={workspace()} inputs={inputs} complete={complete} onClose={onClose} />
        </QueryClientProvider>
      </InputTransferContext.Provider>
    </ApiContext.Provider>,
  );
  return { api, transfer, onClose };
}

const nameField = () => screen.getByRole('textbox', { name: 'Name' });

it('generates the chosen sample and uploads it into the chosen folder', async () => {
  const { api, transfer } = mount([]);
  fireEvent.click(screen.getByRole('radio', { name: /order-body\.json/ }));
  expect(nameField()).toHaveValue('order-body.json');
  const folders = screen.getByRole('combobox', { name: 'Folder' });
  expect(await screen.findByRole('option', { name: 'Services / Same folder' })).toBeInTheDocument();
  fireEvent.change(folders, { target: { value: ids.folder } });
  fireEvent.click(screen.getByRole('button', { name: 'Add sample' }));
  expect(await screen.findByText('Upload complete. Published status is confirmed.')).toBeVisible();
  const prepared = transfer.prepare.mock.calls[0]![0].file as File;
  expect(prepared.name).toBe('order-body.json');
  expect(prepared.size).toBe(new TextEncoder().encode(samples[2]!.content()).byteLength);
  expect(JSON.parse(samples[2]!.content())).toMatchObject({ userId: '{{data.users.id}}' });
  const create = api.records.find((request) => request.method === 'POST' && request.path.endsWith('/inputs'));
  expect(create?.body).toMatchObject({ name: 'order-body.json', folderId: ids.folder });
  expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled();
});

it('refuses a name listed in the chosen folder and offers the next free one', async () => {
  const { api } = mount(inRoot('users.csv', 'users-2.csv'), false);
  expect(screen.getByText('Same workspace already has a file called users.csv. Choose another name.')).toBeVisible();
  expect(screen.queryByText(/Must be unique in the folder/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Add sample' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Use users-3.csv' }));
  expect(nameField()).toHaveValue('users-3.csv');
  expect(screen.getByText('Must be unique in the folder. Only names on the listed page are checked.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Add sample' })).toBeEnabled();
  fireEvent.change(nameField(), { target: { value: 'users.csv' } });
  await screen.findByRole('option', { name: 'Services / Same folder' });
  fireEvent.change(screen.getByRole('combobox', { name: 'Folder' }), { target: { value: ids.folder } });
  expect(screen.queryByText(/already has a file called/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Add sample' })).toBeEnabled();
  expect(api.records.every((request) => request.method === 'GET')).toBe(true);
});

it('keeps fixed, deterministic sample content', () => {
  expect(samples.map((sample) => sample.name)).toEqual(['users.csv', 'product-ids.csv', 'order-body.json']);
  for (const sample of samples) expect(sample.content()).toBe(sample.content());
  const users = samples[0]!.content().trim().split('\n');
  expect(users).toHaveLength(1001);
  expect(users[0]).toBe('id,email,name,country');
  expect(samples[1]!.content().trim().split('\n')).toHaveLength(501);
  expect(freeName('order-body.json', new Set(['order-body-2.json']))).toBe('order-body-3.json');
});
