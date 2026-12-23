import { matchRoutes } from 'react-router-dom';
import { routes, validId } from './routes.js';

export type ShellScope = { organizationId?: string; workspaceId?: string };
export type NavKey = 'workspaces' | 'engines' | 'settings' | 'docs';
export type NavItem = { key: NavKey; label: string; to: string; current: boolean };
export type WorkspaceSection =
  'overview' | 'suites' | 'runs' | 'inputs' | 'environments' | 'exports' | 'settings' | 'access';
/** The last location (pathname + search) remembered under a key, if any. */
export type Recall = (key: string) => string | undefined;

const scopePattern = /^\/organizations\/([^/]+)(?:\/workspaces\/([^/]+))?/;
const sectionPattern = /^\/organizations\/[^/]+\/workspaces\/[^/]+\/([^/]+)(\/[^/]+)?$/;
const detailSections = new Set<WorkspaceSection>(['suites', 'runs', 'inputs']);
const remembered = new Set<NavKey>(['workspaces', 'engines', 'settings']);
export const workspaceSections: readonly WorkspaceSection[] = [
  'overview',
  'suites',
  'runs',
  'inputs',
  'environments',
  'exports',
  'settings',
  'access',
];

function decoded(segment: string | undefined) {
  if (segment === undefined) return undefined;
  try {
    const value = decodeURIComponent(segment);
    return validId(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The organisation and workspace named by the current path, when valid. */
export function shellScope(pathname: string): ShellScope {
  const match = scopePattern.exec(pathname);
  const organizationId = decoded(match?.[1]);
  if (!organizationId) return {};
  const workspaceId = decoded(match?.[2]);
  return workspaceId ? { organizationId, workspaceId } : { organizationId };
}

function trimmed(pathname: string) {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

/**
 * The workspace section a path belongs to: the section's list and its detail pages
 * (a run, a suite, an input). Compare and the suite script page sit outside the
 * workspace frame and belong to no section.
 */
export function workspaceSection(pathname: string): WorkspaceSection | undefined {
  const path = trimmed(pathname);
  if (!shellScope(path).workspaceId) return undefined;
  const [, section, detail] = sectionPattern.exec(path) ?? [];
  const known = workspaceSections.find((candidate) => candidate === section);
  if (!known || detail === undefined) return known;
  return detailSections.has(known) && detail !== '/compare' ? known : undefined;
}

/** The root address of one workspace section, where its tab leads when it is current. */
export function sectionRoot(organizationId: string, workspaceId: string, section: WorkspaceSection): string {
  if (section === 'overview') return routes.workspaceOverview(organizationId, workspaceId);
  if (section === 'settings') return routes.workspaceSettings(organizationId, workspaceId);
  if (section === 'access') return routes.workspaceAccess(organizationId, workspaceId);
  return routes[section](organizationId, workspaceId);
}

/** Memory keys carry the scope, so a remembered location never leads into another scope. */
export function headerMemoryKey(key: NavKey, organizationId: string | undefined) {
  return key === 'engines' ? 'header:engines' : `header:${key}:${organizationId?.toLowerCase() ?? ''}`;
}
export function sectionMemoryKey(organizationId: string, workspaceId: string, section: WorkspaceSection) {
  return `section:${organizationId.toLowerCase()}:${workspaceId.toLowerCase()}:${section}`;
}

function rootTargets(scope: ShellScope): Record<NavKey, string> {
  const { organizationId } = scope;
  return {
    workspaces: organizationId ? routes.organizationWorkspaces(organizationId) : routes.workspaces,
    engines: routes.engines,
    settings: organizationId ? routes.organizationSettings(organizationId) : routes.settings,
    docs: routes.docs,
  };
}

/** Which header item a path belongs to; undefined for unknown addresses. */
export function currentNavKey(pathname: string): NavKey | undefined {
  const path = trimmed(pathname);
  const { organizationId, workspaceId } = shellScope(path);
  // Every workspace page, its Overview tab and its Settings section included, is Workspaces.
  if (workspaceId) return 'workspaces';
  const exact = new Map<string, NavKey>([
    [routes.organizations, 'workspaces'],
    [routes.workspaces, 'workspaces'],
    [routes.engines, 'engines'],
    [routes.settings, 'settings'],
    [routes.reference, 'docs'],
  ]);
  if (organizationId) {
    exact.set(routes.organization(organizationId), 'workspaces');
    exact.set(routes.organizationWorkspaces(organizationId), 'workspaces');
    exact.set(routes.organizationSettings(organizationId), 'settings');
  }
  return exact.get(path);
}

/**
 * Header navigation. There is one Overview, the workspace tab: Workspaces leads to the
 * organization's workspace list (with its summary) and is current there and on every
 * workspace page (its Overview tab, suites,
 * runs, inputs, exports, settings, compare); Settings is the installation or
 * organization level. A current item leads to its root; any other item leads to the
 * last location remembered inside it for the scope (`recall`), else to its root.
 * `remembered` is the shell's remembered organization, used on pages outside one.
 */
export function navItems(pathname: string, recall: Recall = () => undefined, rememberedScope: ShellScope = {}) {
  const scope = shellScope(trimmed(pathname));
  const organizationId = scope.organizationId ?? rememberedScope.organizationId;
  const roots = rootTargets(organizationId ? { organizationId } : {});
  const current = currentNavKey(pathname);
  const labels: [NavKey, string][] = [
    ['workspaces', 'Workspaces'],
    ['engines', 'Engines'],
    ['settings', 'Settings'],
    ['docs', 'Docs'],
  ];
  return labels.map(([key, label]): NavItem => {
    const memory = remembered.has(key) && key !== current ? recall(headerMemoryKey(key, organizationId)) : undefined;
    return { key, label, to: memory ?? roots[key], current: key === current };
  });
}

/**
 * The memory keys under which a location is remembered: its header item (scoped to the
 * path's organization, or the remembered one on pages outside an organization) and,
 * inside a workspace, its section.
 */
export function navMemoryKeys(pathname: string, rememberedScope: ShellScope = {}): string[] {
  const path = trimmed(pathname);
  const key = rememberedKey(path);
  if (!key) return [];
  const { organizationId, workspaceId } = shellScope(path);
  const keys = [headerMemoryKey(key, organizationId ?? rememberedScope.organizationId)];
  const section = workspaceSection(path);
  if (section && organizationId && workspaceId) keys.push(sectionMemoryKey(organizationId, workspaceId, section));
  return keys;
}

/** `/` and `/workspaces` only redirect to the remembered organization: nothing to remember there. */
function rememberedKey(path: string): NavKey | undefined {
  const key = currentNavKey(path);
  if (!key || !remembered.has(key)) return undefined;
  return shellScope(path).organizationId || key === 'engines' || key === 'settings' ? key : undefined;
}

/**
 * The identity of the surface the shell swaps: one per workspace frame (its sections
 * swap inside it), one for the Settings frame (installation and organization levels),
 * otherwise the page path.
 */
export function surfaceKey(pathname: string): string {
  const path = trimmed(pathname);
  const frame = /^\/organizations\/[^/]+\/workspaces\/[^/]+/.exec(path)?.[0];
  if (frame && (path === frame || workspaceSection(path) !== undefined)) return frame;
  if (path === routes.settings || /^\/organizations\/[^/]+\/settings$/.test(path)) return 'settings';
  return path;
}

const badgeRoutes = [
  routes.organizationPattern,
  routes.organizationWorkspacesPattern,
  routes.workspacePattern,
  routes.workspaceOverviewPattern,
  routes.organizationSettingsPattern,
  routes.workspaceSettingsPattern,
  routes.runsPattern,
  routes.runPattern,
  routes.comparisonPattern,
  routes.inputsPattern,
  routes.inputDetailPattern,
  routes.exportsPattern,
  routes.suitesPattern,
  routes.suitePattern,
  routes.suiteScriptPattern,
].map((path) => ({ path }));

/** Header reads obey the same complete route/UUID validation as the destination. */
export function badgeScope(pathname: string): ShellScope {
  const match = matchRoutes(badgeRoutes, pathname)?.[0];
  return match && Object.values(match.params).every(validId) ? shellScope(pathname) : {};
}
