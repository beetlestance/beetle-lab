import { SemanticError } from '../domain/namespaces/index.js';
import type { ApiError } from '@beetle/contracts/api';
import { RunRefused, StorageError } from '../adapters/outbound/sqlite/index.js';
import type { ErrorCode } from '../adapters/outbound/sqlite/index.js';

const codes = {
  invalid_input: 'malformed_request',
  invalid_value: 'invalid_value',
  not_found: 'not_found',
  conflict: 'conflict',
  search_too_broad: 'search_too_broad',
  search_indexing: 'search_indexing',
  capacity_unavailable: 'capacity_unavailable',
  queue_full: 'storage_unavailable',
  closed: 'storage_unavailable',
  read_only: 'forbidden',
  unavailable: 'storage_unavailable',
  // A statement the store could not run fails that request only; the backend stays up.
  internal: 'internal_error',
  owned: 'storage_unavailable',
  schema_newer: 'storage_unavailable',
  protected_dependency: 'protected_dependency',
  pin_limit: 'conflict',
  run_active: 'conflict',
  organization_has_active_workspaces: 'conflict',
  namespace_unfinished: 'conflict',
  namespace_not_empty: 'conflict',
  run_pinned: 'protected_dependency',
  cleanup_in_progress: 'conflict',
  folder_name_conflict: 'conflict',
  organization_slug_conflict: 'conflict',
  workspace_name_conflict: 'conflict',
  suite_name_conflict: 'conflict',
  suite_not_empty: 'conflict',
  folder_depth: 'invalid_value',
  suite_input_total: 'invalid_value',
  suite_too_large: 'invalid_value',
  export_files_too_large: 'invalid_value',
  suite_input_rows: 'invalid_value',
  agent_not_allowed: 'invalid_value',
  agent_label_required: 'invalid_value',
  personal_agents_off: 'invalid_value',
  snapshot_target: 'invalid_value',
  snapshot_prod: 'invalid_value',
  agent_limit: 'capacity_unavailable',
  personal_agent_limit: 'capacity_unavailable',
  personal_agent_total: 'capacity_unavailable',
  environment_problems: 'invalid_value',
  answer_too_large: 'invalid_value',
  environment_changed: 'conflict',
  environment_name_conflict: 'conflict',
  environment_limit: 'capacity_unavailable',
  retention_previews_full: 'capacity_unavailable',
  environment_person_only: 'forbidden',
  environment_run_person_only: 'forbidden',
  environment_admins_only: 'forbidden',
  environment_account_run_active: 'conflict',
  environment_personal_agent: 'invalid_value',
  environment_local_person: 'forbidden',
  // Decision 064: the Run's attempt was set aside; its outputs cannot be removed or released.
  attempt_set_aside: 'conflict',
} as const satisfies Record<ErrorCode, ApiError['code']>;
const reasons = {
  pin_limit: 'pin_limit',
  run_active: 'active',
  organization_has_active_workspaces: 'active',
  namespace_unfinished: 'unfinished',
  namespace_not_empty: 'not_empty',
  suite_not_empty: 'not_empty',
  run_pinned: 'pinned',
  cleanup_in_progress: 'cleanup_in_progress',
} as const satisfies Partial<Record<ErrorCode, NonNullable<ApiError['reason']>>>;

/** Bootstrap bridges concrete storage errors; HTTP/use cases never import SQLite. */
export function classifyMetadataError(error: unknown): ApiError['code'] | undefined {
  return error instanceof StorageError ? codes[error.code] : undefined;
}

/** Fixed protection reason for pin and removal refusals. */
export function explainMetadataError(error: unknown): NonNullable<ApiError['reason']> | undefined {
  if (!(error instanceof StorageError) || !Object.hasOwn(reasons, error.code)) return undefined;
  return reasons[error.code as keyof typeof reasons];
}

/** Fixed field categories; no database message or submitted value crosses HTTP. */
export function metadataFieldIssue(error: unknown): FieldIssue | undefined {
  // A save's size is refused before it reaches storage.
  if (error instanceof SemanticError) return error.detail === 'suite_too_large' ? error.detail : undefined;
  if (!(error instanceof StorageError)) return undefined;
  return (fieldIssues as readonly string[]).includes(error.code) ? (error.code as FieldIssue) : undefined;
}
/** Settings leaf pointers the storage worker already reduced to the closed set. */
export function metadataSettingsFields(error: unknown): readonly unknown[] {
  return error instanceof StorageError && error.code === 'invalid_value' ? error.fields : [];
}
export function metadataLargestRun(error: unknown): unknown {
  return error instanceof StorageError ? error.largest : undefined;
}
const fieldIssues = [
  'folder_name_conflict',
  'folder_depth',
  'suite_input_total',
  'suite_too_large',
  'export_files_too_large',
  'suite_input_rows',
  'agent_not_allowed',
  'agent_label_required',
  'personal_agents_off',
  'snapshot_target',
  'snapshot_prod',
  'agent_limit',
  'personal_agent_limit',
  'personal_agent_total',
  'suite_name_conflict',
  'suite_not_empty',
  'organization_slug_conflict',
  'workspace_name_conflict',
  'environment_changed',
  'environment_name_conflict',
  'environment_limit',
  'retention_previews_full',
  'environment_person_only',
  'environment_run_person_only',
  'environment_admins_only',
  'environment_account_run_active',
  'environment_personal_agent',
  'environment_local_person',
  'answer_too_large',
] as const;
type FieldIssue = (typeof fieldIssues)[number];

export function metadataRunProblems(error: unknown): unknown {
  return error instanceof RunRefused ? error.problems : undefined;
}
export function metadataOutputRoom(error: unknown): unknown {
  return error instanceof StorageError ? error.room : undefined;
}
/** Every metadata error bridge the API server takes, in one place for composition. */
export const metadataErrorOptions = Object.freeze({
  classify: classifyMetadataError,
  explain: explainMetadataError,
  fieldIssue: metadataFieldIssue,
  settingsFields: metadataSettingsFields,
  largestRun: metadataLargestRun,
  outputRoom: metadataOutputRoom,
  runProblems: metadataRunProblems,
});
