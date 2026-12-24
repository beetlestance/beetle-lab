import type {
  ArchiveEnvironmentRequest,
  CreateEnvironmentRequest,
  Environment,
  EnvironmentList,
  LocalValues,
  PutLocalValuesRequest,
  PutWorkspaceValuesRequest,
  UpdateEnvironmentRequest,
  WorkspaceEnvironment,
  WorkspaceEnvironmentList,
  WorkspaceScope,
} from '@beetle/contracts/api';

type OrganizationScope = EnvironmentList['scope'];

/**
 * An organization's environments and the values added to them. Every environment change writes a new immutable
 * version; every change is safe to repeat.
 */
export interface EnvironmentStore {
  list(scope: OrganizationScope): Promise<EnvironmentList>;
  get(scope: OrganizationScope, id: string): Promise<Environment>;
  create(id: string, request: CreateEnvironmentRequest): Promise<Environment>;
  update(id: string, request: UpdateEnvironmentRequest): Promise<Environment>;
  archive(id: string, request: ArchiveEnvironmentRequest): Promise<Environment>;
  listWorkspace(scope: WorkspaceScope): Promise<WorkspaceEnvironmentList>;
  putWorkspaceValues(id: string, request: PutWorkspaceValuesRequest): Promise<WorkspaceEnvironment>;
  /** The caller's own values for a local environment. */
  getLocalValues(scope: OrganizationScope, id: string): Promise<LocalValues>;
  putLocalValues(id: string, request: PutLocalValuesRequest): Promise<LocalValues>;
}
