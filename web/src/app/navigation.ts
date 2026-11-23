import { matchRoutes } from 'react-router-dom';
import { routes, validId } from './routes.js';

export type ShellScope = { organizationId?: string; workspaceId?: string };
export type NavKey = 'overview' | 'workspaces' | 'engines' | 'settings' | 'docs';
export type NavItem = { key: NavKey; label: string; to: string; current: boolean };

const scopePattern = /^\/organizations\/([^/]+)(?:\/workspaces\/([^/]+))?/;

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

function overviewTarget({ organizationId, workspaceId }: ShellScope) {
  if (organizationId && workspaceId) return routes.workspaceOverview(organizationId, workspaceId);
  if (organizationId) return routes.organization(organizationId);
  return routes.organizations;
}

function workspacesTarget({ organizationId }: ShellScope) {
  return organizationId ? routes.organizationWorkspaces(organizationId) : routes.workspaces;
}

function settingsTarget({ organizationId }: ShellScope) {
  if (organizationId) return routes.organizationSettings(organizationId);
  return routes.settings;
}

/**
 * Header navigation, scoped to the current organisation and workspace. Overview is
 * the current scope's overview and is current only there; Workspaces is current on
 * every other workspace page (suites, runs, run pages, inputs, exports, settings,
 * compare); Settings is the installation or organization level.
 */
export function navItems(pathname: string): NavItem[] {
  const path = trimmed(pathname);
  const scope = shellScope(path);
  const overview = overviewTarget(scope);
  const workspaces = workspacesTarget(scope);
  const onOverview = path === overview;
  // A workspace's settings are one of its sections, so they belong to Workspaces.
  const workspacePage = !onOverview && /^\/organizations\/[^/]+\/workspaces\/[^/]+(\/|$)/.test(path);
  const settings = !workspacePage && (path.endsWith('/settings') || path === routes.settings);
  return [
    { key: 'overview', label: 'Overview', to: overview, current: onOverview },
    { key: 'workspaces', label: 'Workspaces', to: workspaces, current: path === workspaces || workspacePage },
    { key: 'engines', label: 'Engines', to: routes.engines, current: path === routes.engines },
    { key: 'settings', label: 'Settings', to: settingsTarget(scope), current: settings },
    { key: 'docs', label: 'Docs', to: routes.docs, current: path === routes.reference },
  ];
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
