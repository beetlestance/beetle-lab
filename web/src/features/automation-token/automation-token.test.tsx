// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { apiError, json, mount, testClient } from '../../app/test-fixtures.js';
import { routes } from '../../app/routes.js';
import { settings } from '../settings/test-fixtures.js';
import { headerLine, statusText } from './model.js';

afterEach(cleanup);
const token = 'Z'.repeat(43);
const createdAt = '2026-12-17T08:00:00.000Z';

function open(handler: (path: string, method: string) => Response | undefined) {
  const api = testClient((request) => {
    if (request.path.endsWith('/automation-token')) {
      const reply = handler(request.path, request.method);
      if (reply) return reply;
    }
    return json(settings());
  });
  mount(api.client, routes.settings);
  return api;
}

it('creates a token from Settings and shows its header line once', async () => {
  let configured = false;
  const api = open((_path, method) => {
    if (method === 'PUT') {
      configured = true;
      return json({ token, createdAt });
    }
    return json(configured ? { configured: true, createdAt } : { configured: false, createdAt: null });
  });
  fireEvent.click(await screen.findByRole('radio', { name: 'Automation' }, { timeout: 5000 }));
  expect(await screen.findByText(/^No token\./)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
  expect(await screen.findByRole('textbox', { name: 'Authorization header line' })).toHaveValue(headerLine(token));
  expect(screen.getByText(statusText({ configured: true, createdAt }))).toBeInTheDocument();
  expect(api.records.filter((request) => request.method === 'PUT')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
  expect(screen.queryByRole('textbox', { name: 'Authorization header line' })).not.toBeInTheDocument();
  expect(document.body.textContent).not.toContain(token);
});

it('asks before replacing or deleting an existing token, and reports a refused change', async () => {
  let refuse = true;
  const api = open((_path, method) => {
    if (method === 'DELETE')
      return refuse ? json(apiError('storage_unavailable'), 503) : json({ configured: false, createdAt: null });
    return json({ configured: true, createdAt });
  });
  fireEvent.click(await screen.findByRole('radio', { name: 'Automation' }, { timeout: 5000 }));
  fireEvent.click(await screen.findByRole('button', { name: 'Replace token' }));
  expect(screen.getByText('Replace the token?')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
  expect(api.records.filter((request) => request.method === 'PUT')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Delete token' }));
  expect(screen.getByText('Delete the token?')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
  expect(api.records.filter((request) => request.method === 'DELETE')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Delete token' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Delete token' }).at(-1)!);
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  refuse = false;
  fireEvent.click(await screen.findByRole('button', { name: 'Delete token' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Delete token' }).at(-1)!);
  expect(await screen.findByText(/^No token\./)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Create token' })).toBeInTheDocument();
});
