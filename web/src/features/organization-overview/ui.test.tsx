// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { OrganizationOverview as Snapshot } from '@beetle/contracts/api';
import { routes } from '../../app/routes.js';
import { apiError, deferred, ids, json, mount, readNamespace, testClient, workspace } from '../../app/test-fixtures.js';
import valid from '../../../../contracts/fixtures/api/valid/organization-overview.json';
afterEach(cleanup);

const other = '00000000-0000-4000-8000-000000000081';
type Row = Snapshot['recent'][number];
const row = (id: string, workspaceId: string, requestedAt: string, state: 'active' | 'finished', outcome: 'pending' | 'failed'): Row => ({
  id,
  workspaceId,
  suiteId: id,
  revisionId: id,
  requestedAt,
  state,
  outcome,
});
function base(organizationId = ids.a): Snapshot {
  const value = structuredClone(valid) as Snapshot;
  // Without summaries (an older server) the rows fall back to the bounded lists.
  delete value.workspaceSummaries;
  value.scope = { kind: 'organization', organizationId };
  value.workspaces = 2;
  value.counts = { ...value.counts, folders: 2 };
  value.activity[23]!.count = 2;
  value.activity[23]!.outcomes = {passed:0,failed:1,inProgress:1,other:0};
  return value;
}
function snapshot(organizationId = ids.a): Snapshot {
  const value = base(organizationId);
  const at = value.activity[23]!.from;
  value.counts = { ...value.counts, runs: 2, submitted24h: 2, failed24h: 1, active: 1, finished: 1 };
  value.recent = [
    row('00000000-0000-4000-8000-000000000099', ids.workspace, at, 'active', 'pending'),
    row('00000000-0000-4000-8000-000000000098', other, at, 'finished', 'failed'),
  ];
  value.active = [value.recent[0]!];
  value.activeHasMore = false;
  return value;
}
/** 30 runs, 21 active and more than the listed 20, none of the listed ones in the selected workspace. */
function crowded(): Snapshot {
  const value = base();
  const before = new Date(Date.parse(value.windowStart) - 3_600_000).toISOString();
  value.counts = { ...value.counts, runs: 30, submitted24h: 2, failed24h: 1, active: 21, finished: 9 };
  value.active = Array.from({ length: 20 }, (_, index) =>
    row(`00000000-0000-4000-8000-0000000002${String(99 - index).padStart(2, '0')}`, other, before, 'active', 'pending'),
  );
  value.recent = value.active.slice(0, 8);
  value.activeHasMore = true;
  return value;
}
function reads(overview: () => Response | Promise<Response> = () => json(snapshot())) {
  return (request: { path: string; method: string }) =>
    request.path.endsWith('/overview') ? overview() : readNamespace(request as Parameters<typeof readNamespace>[0]);
}

it('renders the organization hero and per-workspace figures the snapshot can prove', async () => {
  const api = testClient(reads());
  mount(api.client, routes.organization(ids.a));
  // The first test in this file pays the lazy route's cold import.
  expect(
    await screen.findByRole('heading', { level: 1, name: 'Same organization' }, { timeout: 5000 }),
  ).toBeVisible();
  expect(
    await screen.findByText('2 workspaces. 1 run in progress, 2 in the last 24 hours, 1 failed.'),
  ).toBeVisible();
  expect(screen.queryByText(/As of/)).not.toBeInTheDocument();
  const table = await screen.findByRole('table', { name: 'Workspaces' });
  // Organization settings sits below the table with its note, as on the board.
  const settings = screen.getByRole('link', { name: 'Organization settings' });
  expect(settings).toHaveAttribute('href', routes.organizationSettings(ids.a));
  expect(table.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText(/apply to every workspace in this organization unless a workspace overrides them/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Create workspace' })).toBeEnabled();
  const row = within(table).getByRole('row', { name: /Same workspace/ });
  // Right now and Last run both read "Running" for the one active run.
  expect(within(row).getAllByText('Running')).toHaveLength(2);
  expect(within(row).getByRole('link', { name: 'Same workspace' })).toHaveAttribute(
    'href',
    routes.workspace(ids.a, ids.workspace),
  );
  expect(api.records.filter((record) => record.path.endsWith('/overview'))).toHaveLength(1);
  expect(api.records.every((record) => record.method === 'GET')).toBe(true);
});

/** The same two runs with per-workspace summaries for both workspaces (sorted by id). */
function summarised(): Snapshot {
  const value = snapshot();
  const running = value.active[0]!;
  value.counts.suites = 5;
  value.workspaceSummaries = [
    { workspaceId: other, suites: 1, submitted24h: 1, failed24h: 1, active: 0, running: null },
    { workspaceId: ids.workspace, suites: 4, submitted24h: 1, failed24h: 0, active: 1, running: { runId: running.id, suiteId: running.suiteId, suiteName: 'steady-1.2k' } },
  ];
  return value;
}

it('shows suites, 24-hour runs and the running suite from the snapshot summaries without per-row reads', async () => {
  const api = testClient(reads(() => json(summarised())));
  mount(api.client, routes.organization(ids.a));
  const table = await screen.findByRole('table', { name: 'Workspaces' });
  expect(within(table).getByRole('columnheader', { name: 'Suites' })).toBeInTheDocument();
  expect(within(table).getByRole('columnheader', { name: 'Runs, 24 hours' })).toBeInTheDocument();
  const row = within(table).getByRole('row', { name: /Same workspace/ });
  await waitFor(() => expect(within(row).getByText('steady-1.2k')).toBeVisible());
  const cells = within(row).getAllByRole('cell');
  expect(cells[0]).toHaveTextContent('4');
  expect(cells[1]).toHaveTextContent('1');
  expect(cells[2]).toHaveTextContent('Running');
  expect(api.records.filter((record) => record.path.endsWith('/overview'))).toHaveLength(1);
  expect(api.records.filter((record) => /\/workspaces\/[^/?]+\/(overview|suites)/.test(record.path))).toHaveLength(0);
});

it('labels per-workspace figures unknown when the snapshot cannot prove them', async () => {
  const api = testClient(reads(() => json(crowded())));
  mount(api.client, routes.organization(ids.a));
  const table = await screen.findByRole('table', { name: 'Workspaces' });
  const row = within(table).getByRole('row', { name: /Same workspace/ });
  await waitFor(() => expect(within(row).getByText('Not among the 8 latest')).toBeVisible());
  // Right now, and Suites and Runs, 24 hours without summaries.
  expect(within(row).getAllByText('Unknown')).toHaveLength(3);
});

it('hides counts when the overview fails, keeps the workspace list usable and recovers on an explicit refresh', async () => {
  let fail = true;
  const api = testClient(reads(() => (fail ? json(apiError('storage_unavailable'), 503) : json(snapshot()))));
  mount(api.client, routes.organization(ids.a));
  expect(await screen.findByText('Organization overview unavailable. Counts are unknown.')).toBeVisible();
  expect(screen.queryByText(/in the last 24 hours/)).not.toBeInTheDocument();
  const table = await screen.findByRole('table', { name: 'Workspaces' });
  expect(within(table).getAllByText('Unknown')).toHaveLength(4);
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh organization overview' }));
  expect(await screen.findByText(/2 in the last 24 hours/)).toBeVisible();
});

it('shows the Organization / Empty board when workspaces exist but nothing has run', async () => {
  const empty = () => {
    const value = base();
    value.counts = { ...value.counts, runs: 0, submitted24h: 0, failed24h: 0 };
    value.activity.forEach((bucket) => {
      bucket.count = 0;
      bucket.outcomes = { passed: 0, failed: 0, inProgress: 0, other: 0 };
    });
    return value;
  };
  const api = testClient(reads(() => json(empty())));
  mount(api.client, routes.organization(ids.a));
  expect(await screen.findByRole('heading', { level: 1, name: 'No runs in Same organization yet' })).toBeVisible();
  expect(screen.getByText(/^Same workspace is ready\./)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Open Same workspace' })).toHaveAttribute(
    'href',
    routes.suites(ids.a, ids.workspace),
  );
  expect(screen.getByRole('link', { name: 'Organization settings' })).toHaveAttribute(
    'href',
    routes.organizationSettings(ids.a),
  );
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(api.records.filter((record) => record.path.includes('/workspaces?'))).toHaveLength(1);
});

it('shows the empty organization with create and settings actions', async () => {
  const api = testClient((request) =>
    request.path.includes('/workspaces?')
      ? json({ scope: workspace().scope, items: [], nextCursor: null })
      : reads()(request),
  );
  mount(api.client, routes.organization(ids.a));
  expect(await screen.findByRole('heading', { name: 'No workspaces in Same organization yet' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Create workspace' })).toBeEnabled();
  expect(screen.getAllByRole('link', { name: 'Organization settings' })).toHaveLength(1);
});

it('shows loading skeletons for the hero and the workspace table', async () => {
  const held = deferred<Response>();
  const overview = deferred<Response>();
  const api = testClient((request) =>
    request.path.includes('/workspaces?') ? held.promise : reads(() => overview.promise)(request),
  );
  mount(api.client, routes.organization(ids.a));
  expect(await screen.findByText('Loading workspaces…')).toBeInTheDocument();
  expect(screen.getByText('Loading organization overview…')).toBeInTheDocument();
  overview.resolve(json(snapshot()));
  held.resolve(json({ scope: workspace().scope, items: [workspace()], nextCursor: null }));
  expect(await screen.findByRole('table', { name: 'Workspaces' })).toBeVisible();
});

it('shows not found for a missing organization instead of an empty dashboard', async () => {
  const api = testClient(() => json(apiError('not_found'), 404));
  mount(api.client, routes.organization(ids.a));
  expect(await screen.findByRole('heading', { name: "That organization isn't here" })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Back to workspaces' })).toHaveAttribute('href', routes.organizations);
  expect(api.records).toHaveLength(1);
});

it('shows not found for a missing workspace with a link back to its organization’s workspaces', async () => {
  const api = testClient((request) =>
    request.path.endsWith(`/workspaces/${ids.workspace}`) ? json(apiError('not_found'), 404) : readNamespace(request),
  );
  mount(api.client, routes.workspaceOverview(ids.a, ids.workspace));
  expect(await screen.findByRole('heading', { name: "That workspace isn't here" })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Back to workspaces' })).toHaveAttribute(
    'href',
    routes.organizationWorkspaces(ids.a),
  );
});

it('opens an unknown workspace address on Suites and shows it is not found', async () => {
  const api = testClient((request) =>
    request.path.endsWith(`/workspaces/${ids.workspace}`) ? json(apiError('not_found'), 404) : readNamespace(request),
  );
  mount(api.client, routes.workspace(ids.a, ids.workspace));
  // Suites is a lazily loaded route; its first import is slower than the default wait.
  expect(
    await screen.findByRole('heading', { name: "That workspace isn't here" }, { timeout: 5000 }),
  ).toBeVisible();
  expect(screen.getByRole('link', { name: 'Back to workspaces' })).toHaveAttribute(
    'href',
    routes.organizationWorkspaces(ids.a),
  );
});
