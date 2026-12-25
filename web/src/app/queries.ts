import { normalizeRunListQuery } from '@beetle/contracts/api';
import type { RunListQuery } from '@beetle/contracts/api';
import { QueryClient } from '@tanstack/react-query';
import { ApiFailure } from './errors.js';

const root = ['namespace'] as const;
export const queryKeys = {
  workspacesPage: (org: string, cursor = '') => [...queryKeys.workspaces(org), cursor] as const,
  suitesPage: (org: string, workspace: string, cursor = '') => [...queryKeys.suites(org, workspace), cursor] as const,
  runsPage: (org: string, workspace: string, cursor = '', query: RunListQuery = { limit: 100 }) => {
    const q = normalizeRunListQuery(query);
    // Every filter is part of the key; one that is not set holds its place.
    const filters = [q.state, q.outcome, q.order, q.name, q.runIdPrefix, q.suiteId, q.environmentId];
    return [
      ...queryKeys.runs(org, workspace),
      'page',
      String(q.limit),
      ...filters.map((value) => value ?? ''),
      q.pinned === true ? 'pinned' : '',
      q.includeCounts === true ? 'counts' : '',
      cursor,
    ] as const;
  },
  latestRevisionExport: (org: string, workspace: string, revision: string, environment = '') =>
    [...queryKeys.exports(org, workspace), 'latest', 'revision', revision.toLowerCase(), environment] as const,
  revisionScript: (org: string, workspace: string, revision: string, environment = '') =>
    [...queryKeys.exports(org, workspace), 'script', 'revision', revision.toLowerCase(), environment] as const,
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
  environments: (org: string, workspace: string) => [...queryKeys.workspace(org, workspace), 'environments'] as const,
  organizationEnvironments: (org: string) => [...queryKeys.organization(org), 'environments'] as const,
  organizationMembers: (org: string) => [...queryKeys.organization(org), 'members'] as const,
  runPreview: (org: string, workspace: string, revision: string, environment: string, runOn = '') =>
    [
      ...queryKeys.workspace(org, workspace),
      'preview',
      revision.toLowerCase(),
      environment.toLowerCase(),
      runOn,
    ] as const,
  runConfig: (org: string, workspace: string, run: string) =>
    [...queryKeys.run(org, workspace, run), 'config'] as const,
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
  agents: ['installation', 'agents'] as const,
  /** Decision 083: the signed-in person's own agents, and the ones they may run on in a workspace. */
  myAgents: ['installation', 'my-agents'] as const,
  runAgents: (org: string, workspace: string) =>
    ['installation', 'run-agents', org.toLowerCase(), workspace.toLowerCase()] as const,
  /** The agent label a workspace (or one of its suites) requires. */
  agentLabel: (org: string, workspace: string, suite = '') =>
    ['installation', 'agent-label', org.toLowerCase(), workspace.toLowerCase(), suite.toLowerCase()] as const,
  personalAgents: (org: string, workspace: string) =>
    ['installation', 'personal-agents', org.toLowerCase(), workspace.toLowerCase()] as const,
  runAgent: (runId: string) => ['installation', 'run-agent', runId.toLowerCase()] as const,
  accessMe: ['access', 'me'] as const,
  accessUsers: ['access', 'users'] as const,
  serviceAccounts: ['access', 'service-accounts'] as const,
  seenMachines: ['access', 'machine-identities'] as const,
  myTokens: ['access', 'tokens', 'mine'] as const,
  allTokens: ['access', 'tokens', 'all'] as const,
  auditLog: ['access', 'audit'] as const,
  workspaceAccess: (org: string, workspace: string) => [...queryKeys.workspace(org, workspace), 'access'] as const,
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

/** Reads retried after a momentary storage refusal; mutations never retry. */
export const BUSY_READ_RETRIES = 3;

/**
 * The backend allows two large reads at once (suite lists, run events, results) and
 * refuses a third at once with a retryable 503 rather than queueing it. A page firing
 * several reads, or a run ingesting events, makes that routine, so a read retries a
 * few times with short backoff before the refusal is shown.
 */
export function retryBusyRead(failures: number, error: unknown): boolean {
  if (failures >= BUSY_READ_RETRIES || !(error instanceof ApiFailure)) return false;
  const { status, protocol } = error.failure;
  return (
    status === 503 &&
    protocol?.retryable === true &&
    (protocol.code === 'storage_unavailable' || protocol.code === 'capacity_unavailable')
  );
}

export const busyReadDelay = (attempt: number) => 50 * 2 ** attempt;

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: retryBusyRead,
        retryDelay: busyReadDelay,
        gcTime: 60_000,
        staleTime: 0,
        refetchOnWindowFocus: false,
      },
      mutations: { retry: false },
    },
  });
}
