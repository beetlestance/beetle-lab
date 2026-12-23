import type {
  ArchiveEnvironmentRequest,
  CreateEnvironmentRequest,
  Environment,
  EnvironmentList,
  UpdateEnvironmentRequest,
  WorkspaceScope,
} from '@beetle/contracts/api';

/** A workspace's environments. Every change writes a new immutable version and is safe to repeat. */
export interface EnvironmentStore {
  list(scope: WorkspaceScope): Promise<EnvironmentList>;
  get(scope: WorkspaceScope, id: string): Promise<Environment>;
  create(id: string, request: CreateEnvironmentRequest): Promise<Environment>;
  update(id: string, request: UpdateEnvironmentRequest): Promise<Environment>;
  archive(id: string, request: ArchiveEnvironmentRequest): Promise<Environment>;
}
