import { expect, it } from 'vitest';
import {
  badgeScope,
  headerMemoryKey,
  navItems,
  navMemoryKeys,
  sectionMemoryKey,
  shellScope,
  surfaceKey,
  workspaceSection,
} from './navigation.js';
import { readSuitePage, routes } from './routes.js';

const org = '11111111-1111-4111-8111-111111111111';
const ws = '22222222-2222-4222-8222-222222222222';
const run = '33333333-3333-4333-8333-333333333333';

function current(pathname: string) {
  return navItems(pathname)
    .filter((item) => item.current)
    .map((item) => item.key);
}

it('scopes navigation targets to the organisation and workspace in the path', () => {
  expect(shellScope(routes.run(org, ws, run))).toEqual({ organizationId: org, workspaceId: ws });
  expect(shellScope('/organizations/not-a-uuid')).toEqual({});
  const items = navItems(routes.runs(org, ws));
  expect(items.map((item) => [item.label, item.to])).toEqual([
    // Overview is always the organization overview, also inside a workspace.
    ['Overview', routes.organization(org)],
    ['Workspaces', routes.organizationWorkspaces(org)],
    ['Engines', routes.engines],
    ['Settings', routes.organizationSettings(org)],
    ['Docs', routes.docs],
  ]);
});

it('marks exactly one current item per destination', () => {
  expect(current('/')).toEqual(['overview']);
  expect(navItems('/').find((item) => item.key === 'workspaces')?.to).toBe(routes.workspaces);
  expect(current(routes.workspaces)).toEqual(['workspaces']);
  expect(current(routes.organizationWorkspaces(org))).toEqual(['workspaces']);
  // Overview is current only on the organization overview; every workspace page, its
  // Overview tab included, belongs to Workspaces.
  expect(current(routes.workspaceOverview(org, ws))).toEqual(['workspaces']);
  expect(current(routes.organization(org))).toEqual(['overview']);
  expect(current(routes.workspace(org, ws))).toEqual(['workspaces']);
  expect(current(`/organizations/${org}/workspaces/${ws}`)).toEqual(['workspaces']);
  expect(current(routes.suites(org, ws))).toEqual(['workspaces']);
  expect(current(routes.suite(org, ws, run))).toEqual(['workspaces']);
  expect(current(routes.runs(org, ws))).toEqual(['workspaces']);
  expect(current(routes.comparison(org, ws, [run]))).toEqual(['workspaces']);
  expect(current(routes.exports(org, ws))).toEqual(['workspaces']);
  expect(current(routes.run(org, ws, run))).toEqual(['workspaces']);
  expect(current(routes.inputs(org, ws))).toEqual(['workspaces']);
  expect(current(routes.workspaceSettings(org, ws))).toEqual(['workspaces']);
  expect(current(routes.organizationSettings(org))).toEqual(['settings']);
  expect(current(routes.settings)).toEqual(['settings']);
  expect(current(routes.engines)).toEqual(['engines']);
  expect(current(routes.reference)).toEqual(['docs']);
  expect(current('/unknown')).toEqual([]);
});

it('opens a workspace on Suites and keeps its Overview at its own address', () => {
  expect(routes.workspace(org, ws)).toBe(routes.suites(org, ws));
  expect(routes.workspaceOverview(org, ws)).toBe(`/organizations/${org}/workspaces/${ws}/overview`);
});

it('builds suite page URLs that keep the existing tab scheme and read back with defaults', () => {
  const suite = '44444444-4444-4444-8444-444444444444';
  expect(routes.suitePage(org, ws, suite)).toBe(routes.suite(org, ws, suite));
  expect(routes.suitePage(org, ws, suite, { tab: 'edit' })).toBe(`${routes.suite(org, ws, suite)}?tab=edit`);
  expect(routes.suitePage(org, ws, suite, { tab: 'edit', view: 'run-setup' })).toBe(
    `${routes.suite(org, ws, suite)}?tab=edit&view=run-setup`,
  );
  expect(routes.suitePage(org, ws, suite, { tab: 'edit', view: 'form', request: 'get' })).toBe(
    `${routes.suite(org, ws, suite)}?tab=edit&request=get`,
  );
  expect(routes.suitePage(org, ws, suite, { start: true })).toBe(`${routes.suite(org, ws, suite)}?start=1`);
  expect(readSuitePage(new URLSearchParams('tab=edit'))).toEqual({ tab: 'edit', view: 'form', request: null, start: false });
  expect(readSuitePage(new URLSearchParams('tab=bogus&view=json&request=get'))).toEqual({
    tab: 'overview',
    view: 'json',
    request: null,
    start: false,
  });
  expect(routes.suitesFolder(org, ws, run)).toBe(`${routes.suites(org, ws)}?folder=${run}`);
  expect(routes.pinnedRuns(org, ws)).toBe(`${routes.runs(org, ws)}?pinned=true`);
});

it('permits badge reads only after the whole scoped route and every UUID are valid', () => {
  expect(badgeScope(routes.run(org, ws, run))).toEqual({ organizationId: org, workspaceId: ws });
  expect(badgeScope(routes.organization(org))).toEqual({ organizationId: org });
  expect(badgeScope(routes.workspaceOverview(org, ws))).toEqual({ organizationId: org, workspaceId: ws });
  for (const path of [routes.reference, `/organizations/${org}/workspaces/invalid`,
    `/organizations/${org}/workspaces/${ws}/runs/invalid`, `/organizations/${org}/unknown`]) {
    expect(badgeScope(path)).toEqual({});
  }
});

it('places workspace pages in their section and frames them as one surface', () => {
  const suite = '44444444-4444-4444-8444-444444444444';
  expect(workspaceSection(routes.workspaceOverview(org, ws))).toBe('overview');
  expect(workspaceSection(routes.suites(org, ws))).toBe('suites');
  expect(workspaceSection(routes.suite(org, ws, suite))).toBe('suites');
  expect(workspaceSection(routes.run(org, ws, run))).toBe('runs');
  expect(workspaceSection(routes.inputDetail(org, ws, run))).toBe('inputs');
  expect(workspaceSection(routes.workspaceSettings(org, ws))).toBe('settings');
  expect(workspaceSection(routes.comparison(org, ws, [run]).split('?')[0]!)).toBeUndefined();
  expect(workspaceSection(routes.suiteScript(org, ws, suite, run))).toBeUndefined();
  expect(workspaceSection(routes.organization(org))).toBeUndefined();
  const frame = `/organizations/${org}/workspaces/${ws}`;
  expect(surfaceKey(routes.runs(org, ws))).toBe(frame);
  expect(surfaceKey(routes.run(org, ws, run))).toBe(frame);
  expect(surfaceKey(routes.workspaceOverview(org, ws))).toBe(frame);
  expect(surfaceKey(routes.suiteScript(org, ws, suite, run))).toBe(routes.suiteScript(org, ws, suite, run));
  expect(surfaceKey(routes.settings)).toBe(surfaceKey(routes.organizationSettings(org)));
  expect(surfaceKey(routes.engines)).toBe(routes.engines);
});

it('remembers locations per header item and section, scoped so they never cross scopes', () => {
  const memory = new Map<string, string>();
  const visit = (path: string, remembered = {}) => {
    for (const key of navMemoryKeys(path.split('?')[0]!, remembered)) memory.set(key, path);
  };
  const runPage = routes.run(org, ws, run);
  visit(runPage);
  visit(`${routes.engines}?view=planned`);
  visit(routes.settings, { organizationId: org });
  expect(memory.get(headerMemoryKey('workspaces', org))).toBe(runPage);
  expect(memory.get(sectionMemoryKey(org, ws, 'runs'))).toBe(runPage);
  expect(memory.get(headerMemoryKey('settings', org))).toBe(routes.settings);
  // `/` and `/workspaces` only redirect, so they are never remembered.
  expect(navMemoryKeys('/')).toEqual([]);
  expect(navMemoryKeys(routes.workspaces)).toEqual([]);
  const recall = (key: string) => memory.get(key);
  const targets = (path: string) => Object.fromEntries(navItems(path, recall).map((item) => [item.key, item.to]));
  // Elsewhere in the organization each item returns to its last location.
  expect(targets(routes.organization(org))).toMatchObject({
    workspaces: runPage,
    engines: `${routes.engines}?view=planned`,
    settings: routes.settings,
  });
  // The current item leads to its root.
  expect(targets(runPage).workspaces).toBe(routes.organizationWorkspaces(org));
  expect(targets(routes.engines).engines).toBe(routes.engines);
  // Another organization never reaches the first one's remembered workspace.
  const other = '55555555-5555-4555-8555-555555555555';
  expect(targets(routes.organization(other)).workspaces).toBe(routes.organizationWorkspaces(other));
  // Pages outside an organization use the shell's remembered organization.
  expect(Object.fromEntries(navItems(routes.engines, recall, { organizationId: org }).map((i) => [i.key, i.to])))
    .toMatchObject({ overview: routes.organization(org), workspaces: runPage });
});
