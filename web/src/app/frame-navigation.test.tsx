// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Link, MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { App } from './App.js';
import { ids, json, readNamespace, testClient } from './test-fixtures.js';
import type { RequestRecord } from './test-fixtures.js';
import { routes } from './routes.js';

afterEach(cleanup);

const exportsPage = `${routes.exports(ids.a, ids.workspace)}?cursor=second`;
const wait = { timeout: 5000 };

function handler(request: RequestRecord) {
  if (request.path.includes('/exports?'))
    return json({
      scope: { kind: 'workspace', organizationId: ids.a, workspaceId: ids.workspace },
      items: [],
      nextCursor: null,
    });
  return readNamespace(request);
}

function Driver() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <div>
      <output aria-label="Location">{location.pathname + location.search}</output>
      <Link to={exportsPage}>Open exports page two</Link>
      <button onClick={() => void navigate(-1)}>Browser back</button>
      <button onClick={() => void navigate(1)}>Browser forward</button>
    </div>
  );
}

function mount(initial: string) {
  const api = testClient(handler);
  render(
    <MemoryRouter initialEntries={[initial]}>
      <Driver />
      <App apiClient={api.client} />
    </MemoryRouter>,
  );
  return api;
}

const tabs = () => within(screen.getByRole('navigation', { name: 'Workspace sections' }));
const header = () => within(screen.getByRole('navigation', { name: 'Main navigation' }));
const location = () => screen.getByRole('status', { name: 'Location' }).textContent;
const folderReads = (records: RequestRecord[]) => records.filter((row) => row.path.includes('/folders?')).length;

it('keeps the workspace heading and section tabs mounted while the section changes', async () => {
  mount(routes.suites(ids.a, ids.workspace));
  expect(await screen.findByRole('link', { name: 'Same folder' }, wait)).toBeVisible();
  const bar = screen.getByRole('navigation', { name: 'Workspace sections' });
  const heading = screen.getByRole('heading', { level: 1, name: 'Same workspace' }).closest('header');
  fireEvent.click(tabs().getByRole('link', { name: 'Exports' }));
  expect(await screen.findByText('No exports yet', undefined, wait)).toBeVisible();
  // The same DOM nodes: the frame was not remounted or dissolved, only the section was.
  expect(screen.getByRole('navigation', { name: 'Workspace sections' })).toBe(bar);
  expect(screen.getByRole('heading', { level: 1, name: 'Same workspace' }).closest('header')).toBe(heading);
  expect(tabs().getByRole('link', { name: 'Exports' })).toHaveAttribute('aria-current', 'page');
  expect(tabs().getByRole('link', { name: 'Overview' })).toHaveAttribute(
    'href',
    routes.workspaceOverview(ids.a, ids.workspace),
  );
  // In a workspace the header marks Workspaces; the workspace tab is the only Overview.
  expect(header().getByRole('link', { name: /Workspaces/ })).toHaveAttribute('aria-current', 'page');
  expect(header().queryByRole('link', { name: 'Overview' })).not.toBeInTheDocument();
});

it('shows a returned section from cache at once and refreshes it in the background', async () => {
  const api = mount(routes.suites(ids.a, ids.workspace));
  expect(await screen.findByRole('link', { name: 'Same folder' }, wait)).toBeVisible();
  const before = folderReads(api.records);
  fireEvent.click(tabs().getByRole('link', { name: 'Exports' }));
  expect(await screen.findByText('No exports yet', undefined, wait)).toBeVisible();
  fireEvent.click(tabs().getByRole('link', { name: 'Suites' }));
  // No loading state: the cached folders render immediately...
  expect(screen.getByRole('link', { name: 'Same folder' })).toBeVisible();
  expect(screen.queryByText(/Loading/)).not.toBeInTheDocument();
  // ...and one background read refreshes them.
  await waitFor(() => expect(folderReads(api.records)).toBe(before + 1));
});

it('returns each tab and header item to its last location and a current item to its root', async () => {
  mount(routes.suites(ids.a, ids.workspace));
  await screen.findByRole('link', { name: 'Same folder' }, wait);
  fireEvent.click(screen.getByRole('link', { name: 'Open exports page two' }));
  expect(await screen.findByText('No exports yet', undefined, wait)).toBeVisible();
  // The current tab and the current header item lead to their roots.
  expect(tabs().getByRole('link', { name: 'Exports' })).toHaveAttribute('href', routes.exports(ids.a, ids.workspace));
  expect(header().getByRole('link', { name: /Workspaces/ })).toHaveAttribute(
    'href',
    routes.organizationWorkspaces(ids.a),
  );
  fireEvent.click(tabs().getByRole('link', { name: 'Suites' }));
  await screen.findByRole('link', { name: 'Same folder' }, wait);
  expect(tabs().getByRole('link', { name: 'Exports' })).toHaveAttribute('href', exportsPage);
  // The current header item leads to the organization's workspace list.
  fireEvent.click(header().getByRole('link', { name: /Workspaces/ }));
  expect(await screen.findByRole('link', { name: 'Same workspace' }, wait)).toBeVisible();
  expect(location()).toBe(routes.organizationWorkspaces(ids.a));
  expect(header().getByRole('link', { name: /Workspaces/ })).toHaveAttribute('aria-current', 'page');
  // Reopening the workspace finds each tab where the reader left it.
  fireEvent.click(screen.getByRole('link', { name: 'Same workspace' }));
  await screen.findByRole('link', { name: 'Same folder' }, wait);
  expect(tabs().getByRole('link', { name: 'Exports' })).toHaveAttribute('href', exportsPage);
});

it('moves back and forward through sections inside the same frame', async () => {
  mount(routes.suites(ids.a, ids.workspace));
  await screen.findByRole('link', { name: 'Same folder' }, wait);
  const bar = screen.getByRole('navigation', { name: 'Workspace sections' });
  fireEvent.click(tabs().getByRole('link', { name: 'Exports' }));
  await screen.findByText('No exports yet', undefined, wait);
  fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
  expect(await screen.findByRole('link', { name: 'Same folder' }, wait)).toBeVisible();
  expect(location()).toBe(routes.suites(ids.a, ids.workspace));
  expect(tabs().getByRole('link', { name: 'Suites' })).toHaveAttribute('aria-current', 'page');
  fireEvent.click(screen.getByRole('button', { name: 'Browser forward' }));
  expect(await screen.findByText('No exports yet', undefined, wait)).toBeVisible();
  expect(location()).toBe(routes.exports(ids.a, ids.workspace));
  expect(screen.getByRole('navigation', { name: 'Workspace sections' })).toBe(bar);
});

it('redirects the bare workspace address with replace, so Back does not bounce', async () => {
  render(
    <MemoryRouter initialEntries={[routes.organizationWorkspaces(ids.a), `/organizations/${ids.a}/workspaces/${ids.workspace}`]}>
      <Driver />
      <App apiClient={testClient(handler).client} />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('link', { name: 'Same folder' }, wait)).toBeVisible();
  expect(location()).toBe(routes.suites(ids.a, ids.workspace));
  fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
  await waitFor(() => expect(location()).toBe(routes.organizationWorkspaces(ids.a)));
});

it('opens the bare organization address on its workspace list with replace', async () => {
  render(
    <MemoryRouter initialEntries={[routes.engines, routes.organization(ids.a)]}>
      <Driver />
      <App apiClient={testClient(handler).client} />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('link', { name: 'Same workspace' }, wait)).toBeVisible();
  expect(location()).toBe(routes.organizationWorkspaces(ids.a));
  expect(header().queryByRole('link', { name: 'Overview' })).not.toBeInTheDocument();
});
