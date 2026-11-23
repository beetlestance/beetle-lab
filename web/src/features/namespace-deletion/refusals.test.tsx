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

function reads(running: boolean) {
  return (request: RequestRecord) => {
    if (request.method !== 'GET') return json(apiError('conflict'), 409);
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

it('shows what stays from the workspace overview before deleting', async () => {
  const api = testClient(reads(false));
  mount(api.client, routes.organizationWorkspaces(ids.a));
  await deleteWorkspace();
  const stays = await screen.findByRole('region', { name: 'What stays' });
  expect(await within(stays).findByText('14 suites, 1 run')).toBeVisible();
});

it('lists the runs in progress when Beetle refuses to delete a workspace and links to the only one', async () => {
  const api = testClient(reads(true));
  mount(api.client, routes.organizationWorkspaces(ids.a));
  await deleteWorkspace();
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete Same workspace' }));
  const dialog = await screen.findByRole('alertdialog', { name: "Same workspace can't be deleted yet" });
  const progress = within(dialog).getByRole('region', { name: 'Still in progress' });
  expect(await within(progress).findByText('steady-1.2k, run 405b')).toBeVisible();
  expect(within(progress).getByText('Running')).toBeVisible();
  expect(within(dialog).getByRole('link', { name: 'Open run 405b' })).toHaveAttribute(
    'href',
    routes.run(ids.a, ids.workspace, runId),
  );
  expect(within(dialog).getByRole('link', { name: 'exports' })).toHaveAttribute(
    'href',
    routes.exports(ids.a, ids.workspace),
  );
  expect(within(dialog).queryByText('Version or intent conflict')).not.toBeInTheDocument();
});

it('says no runs are in progress and offers no run link when the overview lists none', async () => {
  const api = testClient(reads(false));
  mount(api.client, routes.workspaceSettings(ids.a, ids.workspace));
  fireEvent.click(await screen.findByRole('button', { name: 'Retire workspace…' }, ready));
  fireEvent.change(screen.getByLabelText('Type Same workspace to confirm'), { target: { value: 'Same workspace' } });
  fireEvent.click(screen.getByRole('button', { name: 'Retire workspace' }));
  const dialog = await screen.findByRole('alertdialog', { name: 'Same workspace can’t be retired yet' });
  expect(within(dialog).getByText('Finish or stop this work first, then try again.')).toBeVisible();
  expect(await within(dialog).findByText('No runs are in progress.')).toBeVisible();
  expect(within(dialog).queryByRole('link', { name: /Open run/ })).not.toBeInTheDocument();
});

it('counts what is inside a folder Beetle refuses to delete and opens it', async () => {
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
    if (request.method !== 'GET') return json(apiError('conflict'), 409);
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
  expect(within(dialog).getByRole('link', { name: 'Open Same folder' })).toHaveAttribute(
    'href',
    routes.suitesFolder(ids.a, ids.workspace, ids.folder),
  );
  expect(workspace().rootFolderId).not.toBe(ids.folder);
});
