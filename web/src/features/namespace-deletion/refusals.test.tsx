// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import overview from '../../../../contracts/fixtures/api/valid/workspace-overview.json';
import { apiError, folder, ids, json, mount, readNamespace, testClient, workspace } from '../../app/test-fixtures.js';
import type { RequestRecord } from '../../app/test-fixtures.js';
import { routes } from '../../app/routes.js';
import { settings, workspaceScope } from '../settings/test-fixtures.js';

afterEach(cleanup);
// The first wait includes loading the lazy route chunk.
const ready = { timeout: 5000 };

const runId = '405b0000-0000-4000-8000-000000000001';
const suiteId = '5a1e0000-0000-4000-8000-000000000001';
const lastHour = overview.activity[23]!;
// The client checks overview facts: run totals, recent and active lists and the 24 buckets agree.
const run = { id: runId, suiteId, revisionId: ids.request, requestedAt: lastHour.from, state: 'active', outcome: 'pending' };
function snapshot(running: boolean) {
  const value = structuredClone(overview);
  value.scope = { kind: 'workspace', organizationId: ids.a, workspaceId: ids.workspace };
  const runs = running ? 1 : 0;
  value.counts = { ...value.counts, suites: 14, runs: 1, submitted24h: 1, active: runs, finished: 1 - runs };
  value.activity[23] = { ...lastHour, count: 1, outcomes: { ...lastHour.outcomes, [running ? 'inProgress' : 'other']: 1 } };
  const header = running ? run : { ...run, state: 'finished', outcome: 'inconclusive' };
  return { ...value, recent: [header], active: running ? [run] : [] };
}
const suite = { id: suiteId, scope: folder().scope, version: 1, name: 'steady-1.2k', folderId: ids.root, currentRevisionId: null };
const summary = { suiteId, engineId: null, group: 'no_runs', latestRun: null };
const suites = { scope: folder().scope, items: [suite], nextCursor: null, summaries: [summary] };

const exportId = '0e0e0000-0000-4000-8000-000000000001';
const uploadId = '1f1f0000-0000-4000-8000-000000000001';
const none = { total: 0, items: [] };
const unfinished = {
  reason: 'unfinished',
  blockers: {
    runs: { total: 1, items: [{ id: runId, suiteId, suiteName: 'steady-1.2k', state: 'active' }] },
    exports: { total: 12, items: [{ id: exportId, suiteId, suiteName: null, state: 'generating' }] },
    uploads: { total: 1, items: [{ id: uploadId, name: 'users.csv', state: 'staging' }] },
  },
};
const settled = { reason: 'unfinished', blockers: { runs: none, exports: none, uploads: none } };

function reads(running: boolean, refusal: object = running ? unfinished : settled) {
  return (request: RequestRecord) => {
    if (request.method !== 'GET') return json({ ...apiError('conflict'), ...refusal }, 409);
    if (request.path.endsWith('/overview') && request.path.includes('/workspaces/')) return json(snapshot(running));
    if (request.path.includes('/suites?')) return json(suites);
    if (request.path.endsWith('/settings')) return json(settings(workspaceScope));
    return readNamespace(request);
  };
}

async function deleteWorkspace() {
  fireEvent.click(await screen.findByRole('button', { name: 'Delete Same workspace' }, ready));
  fireEvent.change(screen.getByLabelText('Type Same workspace to confirm'), { target: { value: 'Same workspace' } });
}

it('shows everything deleting removes, pinned runs and runs with notes included (decision 056)', async () => {
  const api = testClient(reads(false));
  mount(api.client, routes.organizationWorkspaces(ids.a));
  await deleteWorkspace();
  const goes = await screen.findByRole('region', { name: 'What is removed' });
  expect(await within(goes).findByText('3 runs (1 pinned, 2 with notes)')).toBeVisible();
  expect(within(goes).getByText('2 suites, 5 saved revisions')).toBeVisible();
  expect(within(goes).getByText('4 inputs')).toBeVisible();
  expect(within(goes).getByText('3.5 MB')).toBeVisible();
  expect(within(goes).getByText(/pinned runs and runs with notes included/)).toBeVisible();
  expect(api.records.some((x) => x.path.endsWith(`/workspaces/${ids.workspace}/retirement-preview`))).toBe(true);
});

it('lists the runs, exports and uploads Beetle names when it refuses to delete a workspace', async () => {
  const api = testClient(reads(true));
  mount(api.client, routes.organizationWorkspaces(ids.a));
  await deleteWorkspace();
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete Same workspace' }));
  const dialog = await screen.findByRole('alertdialog', { name: "Same workspace can't be deleted yet" });
  const runs = within(dialog).getByRole('region', { name: 'Runs in progress' });
  expect(within(runs).getByRole('link', { name: 'steady-1.2k, run 405b' })).toHaveAttribute(
    'href',
    routes.run(ids.a, ids.workspace, runId),
  );
  expect(within(runs).getByText('Running')).toBeVisible();
  const exports = within(dialog).getByRole('region', { name: 'Exports in progress' });
  expect(within(exports).getByText('Suite name unavailable, export 0e0e')).toBeVisible();
  expect(within(exports).getByText('11 more not listed here.')).toBeVisible();
  const uploads = within(dialog).getByRole('region', { name: 'Unfinished uploads' });
  expect(within(uploads).getByRole('link', { name: 'users.csv' })).toHaveAttribute(
    'href',
    routes.inputDetail(ids.a, ids.workspace, uploadId),
  );
  expect(within(dialog).getByRole('link', { name: 'Open run 405b' })).toHaveAttribute(
    'href',
    routes.run(ids.a, ids.workspace, runId),
  );
  expect(within(dialog).getByRole('link', { name: 'Exports' })).toHaveAttribute(
    'href',
    routes.exports(ids.a, ids.workspace),
  );
  expect(within(dialog).queryByText('Version or intent conflict')).not.toBeInTheDocument();
});

it('reads a conflict without a reason as a stale page, not as blockers', async () => {
  const api = testClient(reads(true, {}));
  mount(api.client, routes.organizationWorkspaces(ids.a));
  await deleteWorkspace();
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete Same workspace' }));
  const dialog = await screen.findByRole('alertdialog', { name: "Same workspace can't be deleted yet" });
  expect(within(dialog).getByText('It changed since this page loaded; close and try again.')).toBeVisible();
  expect(within(dialog).queryByRole('region', { name: 'Runs in progress' })).not.toBeInTheDocument();
});

it('says the blocking work has finished and offers no run link when Beetle names none', async () => {
  const api = testClient(reads(false));
  mount(api.client, routes.workspaceSettings(ids.a, ids.workspace));
  fireEvent.click(await screen.findByRole('button', { name: 'Retire workspace…' }, ready));
  fireEvent.change(screen.getByLabelText('Type Same workspace to confirm'), { target: { value: 'Same workspace' } });
  fireEvent.click(screen.getByRole('button', { name: 'Retire workspace' }));
  const dialog = await screen.findByRole('alertdialog', { name: 'Same workspace can’t be retired yet' });
  expect(within(dialog).getByText('Finish or stop this work first, then try again.')).toBeVisible();
  expect(within(dialog).getByText(/The work that blocked this finished after Beetle refused/)).toBeVisible();
  expect(within(dialog).queryByRole('link', { name: /Open run/ })).not.toBeInTheDocument();
});

it('counts what is inside a folder Beetle refuses to delete and opens it', async () => {
  const notEmpty = { reason: 'not_empty', blockers: { contents: { folders: 2, suites: 6, inputs: 3 } } };
  const summaries = [
    {
      folderId: ids.folder,
      suiteCount: 6,
      subfolderCount: 2,
      groups: { in_progress: 0, passed: 0, failed: 0, inconclusive: 0, stopped: 0, no_runs: 6 },
      latestRun: null,
    },
  ];
  const api = testClient((request) => {
    if (request.method !== 'GET') return json({ ...apiError('conflict'), ...notEmpty }, 409);
    if (request.path.includes('/folders?')) return json({ scope: folder().scope, items: [folder()], nextCursor: null, summaries });
    if (request.path.includes('/suites?')) return json({ scope: folder().scope, items: [], nextCursor: null, summaries: [] });
    return readNamespace(request);
  });
  mount(api.client, routes.suites(ids.a, ids.workspace));
  const trigger = await screen.findByLabelText('Actions for Same folder', {}, ready);
  fireEvent.click(trigger);
  const panel = document.getElementById(trigger.getAttribute('popovertarget')!)!;
  panel.removeAttribute('popover');
  panel.hidePopover = () => undefined;
  fireEvent.click(within(panel).getByRole('button', { name: 'Delete Same folder' }));
  fireEvent.change(screen.getByLabelText('Type Same folder to confirm'), { target: { value: 'Same folder' } });
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete Same folder' }));
  const dialog = await screen.findByRole('alertdialog', { name: "Same folder isn't empty" });
  const inside = within(dialog).getByRole('region', { name: 'Inside Same folder' });
  expect(within(inside).getByText('Folders').nextSibling).toHaveTextContent('2');
  expect(within(inside).getByText('Suites').nextSibling).toHaveTextContent('6');
  expect(within(inside).getByText('Input files').nextSibling).toHaveTextContent('3');
  expect(within(dialog).getByRole('link', { name: 'Open Same folder' })).toHaveAttribute(
    'href',
    routes.suitesFolder(ids.a, ids.workspace, ids.folder),
  );
  expect(workspace().rootFolderId).not.toBe(ids.folder);
});

it('names the active workspaces an organisation refusal reports without reading each one', async () => {
  const workspaces = { total: 11, items: [{ id: ids.workspace, name: 'Same workspace', suites: 14, runs: 1 }] };
  const api = testClient((request) => {
    if (request.method !== 'GET') return json({ ...apiError('conflict'), reason: 'active', blockers: { workspaces } }, 409);
    if (request.path.endsWith('/settings')) return json(settings({ kind: 'organization', organizationId: ids.a }));
    return readNamespace(request);
  });
  mount(api.client, routes.organizationSettings(ids.a));
  fireEvent.click(await screen.findByRole('button', { name: 'Retire organization…' }, ready));
  fireEvent.change(screen.getByLabelText('Type Same organization to confirm'), { target: { value: 'Same organization' } });
  fireEvent.click(screen.getByRole('button', { name: 'Retire organization' }));
  const dialog = await screen.findByRole('alertdialog', { name: /still has active workspaces/ });
  const list = within(dialog).getByRole('list', { name: 'Active workspaces' });
  expect(within(list).getByRole('listitem')).toHaveTextContent('Same workspace14 suites, 1 run');
  expect(within(dialog).getByText('10 more active workspaces are listed in Workspaces.')).toBeVisible();
  expect(api.records.filter((record) => record.path.endsWith('/overview'))).toHaveLength(0);
});
