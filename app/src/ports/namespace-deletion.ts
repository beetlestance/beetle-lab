import type {
  DeleteOrganizationRequest,
  DeleteWorkspaceRequest,
  DeleteFolderRequest,
  DeletionReceipt,
  NamespaceBlockers,
  WorkspaceRetirementPreview,
  SettingsScope,
} from '@beetle/contracts/api';
export type NamespaceDeletionIntent =
  | { kind: 'organization'; id: string; request: DeleteOrganizationRequest }
  | { kind: 'workspace'; id: string; request: DeleteWorkspaceRequest }
  | { kind: 'folder'; id: string; request: DeleteFolderRequest };
export type NamespaceDeletionCommand = NamespaceDeletionIntent & { intentDigest: string };
/** The refused target, scoped exactly like its deletion request. */
export interface NamespaceBlockersQuery {
  kind: 'organization' | 'workspace' | 'folder';
  id: string;
  scope: SettingsScope;
}
/** Empty-only, receipt-first atomic metadata deletion; permanent paid marker; no native IO/refund. */
export interface NamespaceDeletionStore {
  delete(command: NamespaceDeletionCommand): Promise<DeletionReceipt>;
  /** One bounded read after a refusal: exact counts and at most 10 sample rows per blocker kind. */
  blockers(query: NamespaceBlockersQuery): Promise<NamespaceBlockers>;
  /** What retiring a visible workspace removes (decision 056); one bounded read. */
  retirementPreview(query: RetirementPreviewQuery): Promise<WorkspaceRetirementPreview>;
}
export interface RetirementPreviewQuery {
  organizationId: string;
  workspaceId: string;
}
export const NAMESPACE_BLOCKER_SAMPLE = 10;
export type NamespaceRefusalReason = 'active' | 'unfinished' | 'not_empty';
/** A busy or non-empty refusal with the blockers read after it; the store refusal stays authoritative. */
export class NamespaceBlockedError extends Error {
  readonly code = 'conflict';
  constructor(
    readonly reason: NamespaceRefusalReason,
    readonly blockers: NamespaceBlockers,
  ) {
    super('Namespace deletion is blocked');
    this.name = 'NamespaceBlockedError';
  }
}

export type NamespaceDeletionOperation = { kind: 'deleteNamespace'; command: NamespaceDeletionCommand };
export type NamespaceBlockersOperation = { kind: 'getNamespaceBlockers'; query: NamespaceBlockersQuery };
export type RetirementPreviewOperation = { kind: 'getWorkspaceRetirementPreview'; query: RetirementPreviewQuery };
