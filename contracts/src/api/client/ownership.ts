import { runChartHistoryMatches } from '../run-chart-history.js';
import type { RunChartHistory, RunEndpointChart } from '../generated/types.js';
import { endpointChartMatches } from '../endpoint-chart.js';
import { runMetricOverviewMatches } from '../metric-overview.js';
import type { RunMetricOverview } from '../generated/types.js';
import { jsonNodeCount } from '../../json.js';
import { revisionListPageMatches } from '../revision-list.js';
import { parentRetentionMatches } from './retention-parent.js';
import type { SuiteRevisionPage, PageQuery } from '../generated/types.js';
import type { RetentionTraversalPage } from '../generated/types.js';
import { retentionResponseMatches, retentionRequestMatches } from './retention-ownership.js';
import { workspaceOverviewMatches, organizationOverviewMatches } from '../overview.js';
import type { WorkspaceOverview, OrganizationOverview, InputUsagePage } from '../generated/types.js';
import type { WorkspaceEnvironment, WorkspaceEnvironmentList } from '../generated/types.js';
import { exportOwnership, exportRequestMatches } from './export-ownership.js';
import { runComparisonRequestMatches, runComparisonSnapshotMatches } from './comparison.js';
import type { RunComparisonRequest, RunComparisonSnapshot } from '../generated/types.js';
import { liveMetricScopeMatches } from '../live-metrics.js';
import type { LiveMetricSnapshot, LiveMetricHistory } from '../generated/types.js';
import { runMetricSeriesPageMatches, runMetricSamplesPageMatches } from './run-metric-ownership.js';
import type { RunMetricSeriesPage, RunMetricSamplesPage } from '../generated/types.js';
import type { ApiOperation } from '../generated/operations.js';
import type { EffectiveSettings, SettingsScope, InputColumns, InputColumnsQuery } from '../generated/types.js';
import type { PreparedInput } from './input.js';
import { secretOwnership } from './secret-ownership.js';
import { inputOwnership } from './input-ownership.js';
import { runArtifactPageMatches } from './run-artifact-ownership.js';
import type { RunArtifactPage } from '../generated/types.js';
import { runEventPageMatches } from './run-event-ownership.js';
import type { RunEventPage } from '../generated/types.js';
import { runOwnership } from './run-ownership.js';
import { folderPageSummariesMatch, suiteListPageMatches } from '../suite-list-page.js';
import type { FolderPage, SuiteListQuery, SuitePage, WorkspaceScope } from '../generated/types.js';

function sameUuid(left: unknown, right: unknown): boolean {
  return typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();
}

/** True when child is at parent or below it; settings sources use the reverse direction. */
function contains(parent: SettingsScope, child: SettingsScope): boolean {
  if (parent.kind === 'installation') return true;
  if (child.kind === 'installation' || !sameUuid(parent.organizationId, child.organizationId)) return false;
  return (
    parent.kind === 'organization' || (child.kind === 'workspace' && sameUuid(parent.workspaceId, child.workspaceId))
  );
}
function equal(left: SettingsScope, right: SettingsScope): boolean {
  return left.kind === right.kind && contains(left, right);
}
function routeOwner(input: PreparedInput): SettingsScope {
  const { organizationId, workspaceId } = input.params;
  if (!organizationId) return { kind: 'installation' };
  return workspaceId ? { kind: 'workspace', organizationId, workspaceId } : { kind: 'organization', organizationId };
}
function retention(operation: ApiOperation): boolean {
  return 'request' in operation && ['RetentionPreviewRequest', 'RetentionApplyRequest'].includes(operation.request);
}
/** These installation-wide session, credential and storage DTOs have no namespace SettingsScope.
 * Their exact local-admin scope and shapes are enforced by shipped schemas.
 */
/** Decision 077: the access operations carry no namespace scope; their schemas are exact. */
const ACCESS_OPERATIONS: ReadonlySet<string> = new Set([
  'getAccessMe',
  'listAccessUsers',
  'patchAccessUser',
  'transferOwnership',
  'listServiceAccounts',
  'createServiceAccount',
  'patchServiceAccount',
  'deleteServiceAccount',
  'listSeenMachineIdentities',
  'listOrganizationMembers',
  'addOrganizationMember',
  'patchOrganizationMember',
  'deleteOrganizationMember',
  'listWorkspaceAccess',
  'putWorkspaceAccess',
  'deleteWorkspaceAccess',
  'listMyTokens',
  'listAllTokens',
  'createAccessToken',
  'revokeAccessToken',
  'listAuditLog',
  // Decision 082: a sign-in waiting for consent belongs to no namespace.
  'getOAuthRequest',
  'decideOAuthRequest',
  // Decision 078: agents and required labels are bound by their route alone.
  'listAgents',
  'createAgent',
  'patchAgent',
  'revokeAgent',
  'getWorkspaceAgentLabel',
  'putWorkspaceAgentLabel',
  'getSuiteAgentLabel',
  'putSuiteAgentLabel',
  'getRunAgent',
  // Decision 083: a person's own agents, and the run choices of one workspace.
  'listRunAgents',
  'listMyAgents',
  'createMyAgent',
  'revokeMyAgent',
  'getWorkspacePersonalAgents',
  'putWorkspacePersonalAgents',
]);
const accessOperation = (name: string): boolean => ACCESS_OPERATIONS.has(name);
function session(operation: ApiOperation): boolean {
  return (
    operation.name === 'openLocalBrowserSession' ||
    operation.name === 'pairBrowserSession' ||
    operation.name === 'getBrowserSession' ||
    operation.name === 'logoutBrowserSession' ||
    operation.name === 'getOidcSignIn' ||
    accessOperation(operation.name) ||
    operation.name === 'checkInstallationStorage'
  );
}

export function requestOwnership(operation: ApiOperation, input: PreparedInput): boolean {
  if (session(operation) || !input.body) return true;
  return (
    retentionRequestMatches(operation, input) &&
    (operation.name !== 'compareRuns' || runComparisonRequestMatches(input.body as unknown as RunComparisonRequest)) &&
    exportRequestMatches(operation, input) &&
    scopedBodyOwnership(operation, input)
  );
}
function scopedBodyOwnership(operation: ApiOperation, input: PreparedInput): boolean {
  const scope = input.body!.scope as SettingsScope;
  const route = routeOwner(input);
  if (retention(operation))
    return route.kind === 'installation' ? scope.kind === 'installation' : contains(route, scope);
  // Organisations themselves are installation-owned; their UUID lives in the route.
  if (operation.path === '/api/v2/organizations/{organizationId}') return scope.kind === 'installation';
  if ('request' in operation && ['PatchWorkspaceRequest', 'DeleteWorkspaceRequest'].includes(operation.request)) {
    return equal({ kind: 'organization', organizationId: input.params.organizationId! }, scope);
  }
  if ('params' in operation && operation.params === 'FolderParams') return contains(route, scope);
  return equal(route, scope);
}

interface OwnedReply {
  scope: SettingsScope;
  id?: string;
  requestId?: string;
  settingsId?: string;
  settingsVersion?: number;
  snapshotId?: string;
  snapshotVersion?: number;
  suiteId?: string;
  items?: { scope: SettingsScope; suiteId?: string }[];
  candidates?: { scope: SettingsScope }[];
  effective?: EffectiveSettings;
}
function expectedOwner(operation: ApiOperation, input: PreparedInput): SettingsScope {
  if (input.body) return input.body.scope as SettingsScope;
  if (operation.response === 'Organization') return { kind: 'installation' };
  if (operation.response === 'Workspace') return { kind: 'organization', organizationId: input.params.organizationId! };
  return routeOwner(input);
}
function identityMatches(operation: ApiOperation, input: PreparedInput, reply: OwnedReply): boolean {
  const params = input.params;
  const identities: Partial<Record<ApiOperation['response'], string | undefined>> = {
    Organization: params.organizationId,
    Workspace: params.workspaceId,
    Folder: params.id,
    Suite: params.suiteId,
    SuiteRevision: params.revisionId,
    Run: params.runId,
    RunPinReceipt: params.runId,
    RunSetAsideClearance: params.runId,
    RunResultSnapshot: params.runId,
    ExportJob: params.exportId,
  };
  if (operation.response === 'DeletionReceipt') {
    return (
      sameUuid(reply.id, params.id ?? params.suiteId ?? params.workspaceId ?? params.organizationId) &&
      sameUuid(reply.requestId, input.body?.requestId)
    );
  }
  // A retry answers with the new Run; run-ownership.ts binds its retryOf to the route's Run.
  const expected = operation.name === 'retryRun' ? undefined : identities[operation.response];
  return expected === undefined || sameUuid(reply.id, expected);
}
function retentionMatches(input: PreparedInput, reply: OwnedReply): boolean {
  const body = input.body!;
  if (
    !sameUuid(reply.requestId, body.requestId) ||
    !sameUuid(reply.settingsId, body.settingsId) ||
    reply.settingsVersion !== body.expectedVersion
  )
    return false;
  if (
    'snapshotId' in body &&
    (!sameUuid(reply.snapshotId, body.snapshotId) || reply.snapshotVersion !== body.snapshotVersion)
  )
    return false;
  return (reply.candidates ?? []).every((candidate) => contains(reply.scope, candidate.scope));
}
function sourceAncestry(scope: SettingsScope, effective: EffectiveSettings): boolean {
  const leaves = [
    effective.runDefaults.engineProfile,
    effective.retention,
    ...Object.values(effective.runDefaults.budget),
  ];
  // An inherited value comes from strictly above the scope it is reported for.
  return leaves.every(
    (leaf) =>
      contains(leaf.source, scope) &&
      (!leaf.inherited || (contains(leaf.inherited.source, scope) && !equal(leaf.inherited.source, scope))),
  );
}

function retentionOwnership(operation: ApiOperation, input: PreparedInput, value: unknown): boolean | undefined {
  if (operation.response === 'RetentionTraversalPage')
    return parentRetentionMatches(input, value as RetentionTraversalPage);
  return retentionResponseMatches(operation, input, value);
}

/** Structural validation precedes this route/body/result binding. Backend SQL authorization is independent. */
type PagedInput = Omit<PreparedInput, 'query'> & {
  query?: Exclude<NonNullable<PreparedInput['query']>, InputColumnsQuery>;
};
export function responseOwnership(operation: ApiOperation, input: PreparedInput, value: unknown): boolean {
  // Capacity is three closed enums with no scope or identity to bind (decision 047).
  if (session(operation) || operation.name === 'getInstallationCapacity') return true;
  const query = input.query;
  if (query && 'kind' in query) return columnOwnership(operation, input, value);
  const paged: PagedInput = {
    params: input.params,
    ...(query ? { query } : {}),
    ...(input.body ? { body: input.body } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  };
  return scopedResponseOwnership(operation, paged, value);
}
function scopedResponseOwnership(operation: ApiOperation, input: PagedInput, value: unknown): boolean {
  const retentionMatch = retentionOwnership(operation, input, value);
  if (retentionMatch !== undefined) return retentionMatch;
  const overview =
    overviewOwnership(operation, input, value) ?? secretOwnership(operation, input, value, routeOwner(input));
  if (overview !== undefined) return overview;
  if (operation.response === 'RunComparisonSnapshot')
    return runComparisonSnapshotMatches(value as RunComparisonSnapshot, input.body as unknown as RunComparisonRequest);
  const live = liveOwnership(operation, input, value);
  if (live !== undefined) return live;
  if (operation.response === 'RunEventPage')
    return runEventPageMatches(value as RunEventPage, {
      id: input.params.runId!,
      scope: routeOwner(input) as RunEventPage['scope'],
      ...input.query!,
    });
  if (operation.response === 'RunArtifactPage')
    return runArtifactPageMatches(value as RunArtifactPage, {
      id: input.params.runId!,
      attemptId: input.params.attemptId!,
      scope: routeOwner(input) as RunArtifactPage['scope'],
      ...input.query!,
    });
  if (operation.response === 'RunMetricSeriesPage')
    return runMetricSeriesPageMatches(value as RunMetricSeriesPage, {
      id: input.params.runId!,
      attemptId: input.params.attemptId!,
      scope: routeOwner(input) as RunMetricSeriesPage['scope'],
      ...input.query!,
    });
  if (operation.response === 'RunMetricSamplesPage')
    return runMetricSamplesPageMatches(value as RunMetricSamplesPage, {
      id: input.params.runId!,
      attemptId: input.params.attemptId!,
      scope: routeOwner(input) as RunMetricSamplesPage['scope'],
      ...input.query!,
    });
  return ownedReply(operation, input, value);
}
function ownedReply(operation: ApiOperation, input: PreparedInput, value: unknown): boolean {
  return genericResponseOwnership(operation, input, value as OwnedReply) && listingOwnership(operation, input, value);
}
/** Suite rows and folder summaries carry derived facts bound to the query and items. */
function listingOwnership(operation: ApiOperation, input: PreparedInput, value: unknown): boolean {
  if (operation.response === 'FolderPage') return folderPageSummariesMatch(value as FolderPage);
  if (operation.response === 'SuiteRevisionPage')
    return revisionListPageMatches(
      value as SuiteRevisionPage,
      routeOwner(input) as WorkspaceScope,
      input.params.suiteId!,
      input.query as PageQuery,
    );
  if (operation.response !== 'SuitePage') return true;
  const owner = routeOwner(input) as WorkspaceScope;
  return suiteListPageMatches(value as SuitePage, owner, input.query as unknown as SuiteListQuery);
}
function genericResponseOwnership(operation: ApiOperation, input: PreparedInput, reply: OwnedReply): boolean {
  if (!equal(expectedOwner(operation, input), reply.scope) || !identityMatches(operation, input, reply)) return false;
  if (reply.items && !reply.items.every((item) => equal(reply.scope, item.scope))) return false;
  if (!resourceOwnership(operation, input, reply)) return false;
  if (retention(operation) && !retentionMatches(input, reply)) return false;
  return !reply.effective || sourceAncestry(reply.scope, reply.effective);
}

function resourceOwnership(operation: ApiOperation, input: PreparedInput, reply: OwnedReply): boolean {
  return (
    revisionOwnership(operation, input, reply) &&
    inputOwnership(operation, input, reply) &&
    runOwnership(operation, input, reply) &&
    exportOwnership(operation, input, reply)
  );
}

function revisionOwnership(operation: ApiOperation, input: PreparedInput, reply: OwnedReply): boolean {
  if (!input.params.suiteId || !['SuiteRevision', 'SuiteRevisionPage'].includes(operation.response)) return true;
  if (!sameUuid(reply.suiteId, input.params.suiteId)) return false;
  return !reply.items || reply.items.every((item) => sameUuid(item.suiteId, input.params.suiteId));
}

/** A workspace's view of environments: each environment belongs to the organisation above the route's workspace. */
function workspaceEnvironmentOwnership(
  operation: ApiOperation,
  input: PreparedInput,
  value: unknown,
): boolean | undefined {
  const organization: SettingsScope = { kind: 'organization', organizationId: input.params.organizationId! };
  const owned = (item: WorkspaceEnvironment) => equal(organization, item.environment.scope);
  if (operation.response === 'WorkspaceEnvironment') {
    const item = value as WorkspaceEnvironment;
    return owned(item) && sameUuid(item.environment.id, input.params.environmentId);
  }
  if (operation.response !== 'WorkspaceEnvironmentList') return undefined;
  const list = value as WorkspaceEnvironmentList;
  return equal(routeOwner(input), list.scope) && list.items.every(owned);
}
/** Fixed-shape replies whose rows carry no scope: overviews and input usage (revision references only). */
function overviewOwnership(operation: ApiOperation, input: PreparedInput, value: unknown): boolean | undefined {
  const environments = workspaceEnvironmentOwnership(operation, input, value);
  if (environments !== undefined) return environments;
  if (operation.response === 'InputUsagePage') {
    const page = value as InputUsagePage;
    return equal(routeOwner(input), page.scope) && sameUuid(page.inputId, input.params.inputId);
  }
  if (operation.response === 'OrganizationOverview')
    return organizationOverviewMatches(value as OrganizationOverview, { organizationId: input.params.organizationId! });
  if (operation.response === 'WorkspaceOverview')
    return workspaceOverviewMatches(value as WorkspaceOverview, {
      organizationId: input.params.organizationId!,
      workspaceId: input.params.workspaceId!,
    });
  if (operation.response === 'RunMetricOverview')
    return runMetricOverviewMatches(value as RunMetricOverview, {
      id: input.params.runId!,
      attemptId: input.params.attemptId!,
      scope: routeOwner(input) as WorkspaceScope,
    });
  if (operation.response === 'RunEndpointChart')
    return endpointChartMatches(value as RunEndpointChart, input, routeOwner(input) as WorkspaceScope);
  if (operation.response === 'RunChartHistory')
    return runChartHistoryMatches(value as RunChartHistory, {
      id: input.params.runId!,
      attemptId: input.params.attemptId!,
      scope: routeOwner(input) as WorkspaceScope,
    });
  return undefined;
}

function columnOwnership(operation: ApiOperation, input: PreparedInput, value: unknown): boolean {
  return (
    operation.response === 'InputColumns' &&
    equal(expectedOwner(operation, input), (value as InputColumns).scope) &&
    inputOwnership(operation, input, value)
  );
}

function liveOwnership(operation: ApiOperation, input: PagedInput, value: unknown): boolean | undefined {
  if (operation.response !== 'LiveMetricSnapshot' && operation.response !== 'LiveMetricHistory') return undefined;
  if (operation.response === 'LiveMetricHistory') {
    try {
      jsonNodeCount(value);
    } catch {
      return false;
    }
  }
  const expected = {
    organizationId: input.params.organizationId!,
    workspaceId: input.params.workspaceId!,
    attemptId: input.params.attemptId!,
    generation: 1,
  };
  if (!liveMetricScopeMatches((value as LiveMetricSnapshot | LiveMetricHistory).scope, expected)) return false;
  return (
    operation.response !== 'LiveMetricHistory' ||
    liveMetricScopeMatches((value as LiveMetricHistory).prefix.scope, expected)
  );
}
