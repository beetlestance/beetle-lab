import type {
  InstallationSettings,
  OrganizationSettings,
  PatchInstallationSettingsRequest,
  PatchOrganizationSettingsRequest,
  PatchWorkspaceSettingsRequest,
  WorkspaceSettings,
} from '@beetle/contracts/api';
import type { RuntimeCeilings } from './validation.js';
import type { AccessVia, PrincipalKind } from '../access/index.js';
import type { SettingsChain } from './resolve.js';

export type SettingsRequest =
  PatchInstallationSettingsRequest | PatchOrganizationSettingsRequest | PatchWorkspaceSettingsRequest;
export interface SettingsCommand {
  kind: 'patchSettings';
  id: string;
  request: SettingsRequest;
  intentDigest: string;
  /** Who asked, for the run notes and audit row of anything the change cancels; not part of the intent. */
  actor?: SettingsActor;
}
export interface SettingsActor {
  kind: PrincipalKind | 'system';
  id: string | null;
  name: string | null;
  via: AccessVia;
  tokenId?: string;
}
export interface SettingsEvidence {
  chain: SettingsChain;
  /** Caller-reported capacity snapshot, obtained without I/O in the transaction. */
  runtime: RuntimeCeilings | null;
}
export interface SettingsChange {
  settings: InstallationSettings | OrganizationSettings | WorkspaceSettings;
  /** Signal only. Admission owns drain/new-work blocking; no active work is killed. */
  admission: 'drain' | 'unchanged';
}
