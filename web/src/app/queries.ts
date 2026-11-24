import { normalizeRunListQuery } from '@beetle/contracts/api';
import type { RunListQuery } from '@beetle/contracts/api';
import { QueryClient } from '@tanstack/react-query';

const root = ['namespace'] as const;
export const queryKeys = {
  workspacesPage: (org: string, cursor = '') => [...queryKeys.workspaces(org), cursor] as const,
  suitesPage: (org: string, workspace: string, cursor = '') => [...queryKeys.suites(org, workspace), cursor] as const,
  runsPage: (org: string, workspace: string, cursor = '', query: RunListQuery = { limit: 100 }) => {
    const q = normalizeRunListQuery(query);
    return [
      ...queryKeys.runs(org, workspace),
      'page',
      String(q.limit),
      q.state ?? '',
      q.outcome ?? '',
      q.order,
      q.name ?? '',
      q.runIdPrefix ?? '',
      q.suiteId ?? '',
      q.pinned === true ? 'pinned' : '',
      q.includeCounts === true ? 'counts' : '',
      cursor,
    ] as const;
  },
  latestRevisionExport: (org: string, workspace: string, revision: string) =>
    [...queryKeys.exports(org, workspace), 'latest', 'revision', revision.toLowerCase()] as const,
  revisionScript: (org: string, workspace: string, revision: string) =>
    [...queryKeys.exports(org, workspace), 'script', 'revision', revision.toLowerCase()] as const,
  exports: (org: string, workspace: string) => [...queryKeys.workspace(org, workspace), 'exports'] as const,
  export: (org: string, workspace: string, id: string) =>
    [...queryKeys.exports(org, workspace), id.toLowerCase()] as const,
  runMetrics: (org: string, workspace: string, run: string, attempt: string) =>
    [...queryKeys.run(org, workspace, run), 'metrics', attempt.toLowerCase()] as const,
  runArtifacts: (org: string, workspace: string, run: string, attempt: string) =>
    [...queryKeys.run(org, workspace, run), 'artifacts', attempt.toLowerCase()] as const,
  runEvents: (org: string, workspace: string, run: string, attempt: string) =>
    [...queryKeys.run(org, workspace, run), 'events', attempt.toLowerCase()] as const,
  runQueue: (org: string, workspace: string, run: string) => [...queryKeys.run(org, workspace, run), 'queue'] as const,
  runLatencyAttribution: (org: string, workspace: string, run: string, attempt: string) =>
    [...queryKeys.run(org, workspace, run), 'latency-attribution', attempt.toLowerCase()] as const,
  runs: (org: string, workspace: string) => [...queryKeys.workspace(org, workspace), 'runs'] as const,
  run: (org: string, workspace: string, id: string) => [...queryKeys.runs(org, workspace), id.toLowerCase()] as const,
  inputs: (org: string, workspace: string) => [...queryKeys.workspace(org, workspace), 'inputs'] as const,
  input: (org: string, workspace: string, id: string) =>
    [...queryKeys.inputs(org, workspace), id.toLowerCase()] as const,
  suites: (org: string, workspace: string) => [...queryKeys.workspace(org, workspace), 'suites'] as const,
  suite: (org: string, workspace: string, id: string) =>
    [...queryKeys.suites(org, workspace), id.toLowerCase()] as const,
  suiteRevisions: (org: string, workspace: string, id: string) =>
    [...queryKeys.suite(org, workspace, id), 'revisions'] as const,
  suiteRevision: (org: string, workspace: string, id: string) =>
    [...queryKeys.workspace(org, workspace), 'revision', id.toLowerCase()] as const,
  /** Installation-wide; never scoped to a workspace. */
  installationStatus: ['installation', 'status'] as const,
  upgradeStatus: ['installation', 'upgrade'] as const,
  engineCatalogue: ['installation', 'engines'] as const,
  settings: ['settings'] as const,
  installationSettings: ['settings', 'installation'] as const,
  organizationSettings: (id: string) => ['settings', 'organization', id.toLowerCase()] as const,
  workspaceSettings: (org: string, id: string) =>
    ['settings', 'organization', org.toLowerCase(), 'workspace', id.toLowerCase()] as const,
  organizations: [...root, 'organizations'] as const,
  organization: (id: string) => [...root, 'organization', id.toLowerCase()] as const,
  workspaces: (id: string) => [...root, 'organization', id.toLowerCase(), 'workspaces'] as const,
  workspace: (org: string, id: string) =>
    [...root, 'organization', org.toLowerCase(), 'workspace', id.toLowerCase()] as const,
  folders: (org: string, id: string) =>
    [...root, 'organization', org.toLowerCase(), 'workspace', id.toLowerCase(), 'folders'] as const,
};

/**
 * Organization and workspace reads are shared by the workspace frame and the section
 * inside it. A section mounting just after the frame's read settled reuses that answer
 * instead of repeating it; invalidation (rename, retirement) still refetches at once.
 */
export const namespaceStaleTime = 30_000;

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 60_000, staleTime: 0, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
}
