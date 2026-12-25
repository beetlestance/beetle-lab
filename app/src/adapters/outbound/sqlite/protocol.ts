import type { OutputRoom, RunSize } from '../../../domain/settings/index.js';
import type { OrganizationOverview } from '@beetle/contracts/api';
import type { OrganizationOverviewQuery } from '../../../ports/overview.js';
import type {
  NamespaceBlockersOperation,
  NamespaceDeletionOperation,
  RetirementPreviewOperation,
} from '../../../ports/namespace-deletion.js';
import type { DeletionReceipt, NamespaceBlockers, WorkspaceRetirementPreview } from '@beetle/contracts/api';
import type { RetentionOperation, RetentionValue } from '../../../ports/retention.js';
import type { HistoryJobRetirement } from '../../../ports/run-history.js';
import type { BackendSettlementOperation, BackendSettlementValue } from '../../../ports/output-settlement-metadata.js';
import type { HistoryOperation } from '../../../ports/run-history.js';
import type { RunHistoryJob } from '../../../ports/run-history.js';
import type { RunHistorySummary } from '@beetle/contracts/api';
import type { OverviewQuery } from '../../../ports/overview.js';
import type {
  MetadataUpgradeFacts,
  PoolUsageFacts,
  RunQueueFacts,
  UnfinishedWorkFacts,
} from '../../../ports/installation-status.js';
import type { StatusOperation } from './installation-status/wire.js';
import type { WorkspaceOverview } from '@beetle/contracts/api';
import type { ExportOperation, ExportValue } from './export-jobs/protocol.js';
import type { ExportConfiguration } from '../../../ports/exports.js';
import type { LocalSessionOperation, LocalSessionRecord } from '../../../ports/local-session.js';
import type { AccessOperation } from './access/limits.js';
import type { AgentOperation } from './agents/limits.js';
import type { EnvironmentOperation } from './environments/limits.js';
import type { OutputDeletionOperation, OutputDeletionValue } from '../../../ports/output-deletion-metadata.js';
import type { RunExecutionSnapshot } from '../../../ports/run-live-metrics.js';
import type {
  PublishedArtifactRead,
  RunArtifactListQuery,
  RunAttemptReadKey,
  RunArtifactKey,
} from '../../../ports/run-artifacts.js';
import type { RunEventsQuery } from '../../../ports/run-events.js';
import type { AbsenceOperation } from './output-absence/operations.js';
import type { ChartJobOperation } from './chart-jobs/operations.js';
import type { LiveHistoryOperation, LiveHistoryValue } from './live-history/operations.js';
import type { ClaimedChartJob } from '../../../ports/chart-jobs.js';
import type { OutputAbsenceState, OutputAbsenceFinalizationReply } from '../../../ports/output-absence.js';
import type { OutputFinalizationRequest, OutputFinalizationReply } from '../../../ports/output-finalization.js';
import type { OutputArtifactClaim, OutputArtifactProgress } from '../../../ports/output-artifacts.js';
import type { OutputFileRecord } from '../../../ports/output-bytes.js';
import type { Owned, SourceEnvelope } from '@beetle/contracts/output-source';
import type { OutputAdoptRequest, OutputCustodyState, OutputPage } from '../../../ports/output-custody.js';
import type {
  EventBinding,
  EventScan,
  EventPage,
  EventCursorState,
  EventIngestRequest,
  EventIngestResult,
  EventAckRequest,
  EventProblemRequest,
  EventClosureAck,
  EventClosureState,
} from '../../../ports/events.js';
import type {
  RunConfiguration,
  RunCommand,
  RetryRunCommand,
  CancelRunCommand,
  SetRunNoteCommand,
  RunKey,
  RunList,
} from '../../../ports/runs.js';
import type { ClearRunSetAsideCommand, RunPinCommand, RunSetAsideClearanceOutcome } from '../../../ports/runs.js';
import type { RunPinReceipt } from '@beetle/contracts/api';
import type {
  DispatchKey,
  DispatchScan,
  DispatchObservationRequest,
  DispatchPage,
  DispatchOffer,
  DispatchClaim,
  DispatchObservation,
} from '../../../ports/dispatch.js';
import type {
  Run,
  RunPage,
  RunResultSnapshot,
  RunEventPage,
  RunArtifactPage,
  LiveMetricHistory,
  RunStoppedHistory,
} from '@beetle/contracts/api';
import type {
  InputCommand,
  InputAdvance,
  InputKey,
  InputList,
  InputRecoveryPage,
  InputRecord,
  InputReceipt,
  InputPage,
  InputStorage,
  InputShapeRecord,
  InputUsagePage,
  InputUsageQuery,
} from '../../../ports/inputs.js';
import type { Suite, SuiteRevision, SuitePage, SuiteRevisionPage } from '@beetle/contracts/api';
import type { SuiteCommand, SuiteKey, SuiteList, RevisionList } from '../../../ports/suites.js';
import type {
  SettingsScope,
  Organization,
  Workspace,
  Folder,
  InstallationSettings,
  OrganizationSettings,
  WorkspaceSettings,
} from '@beetle/contracts/api';
import type { NamespaceCommand } from '../../../ports/namespaces.js';
import type { EntityKey, ListQuery, EntityPage } from '../../../ports/namespace-reader.js';
export type { EntityKind, EntityKey, ListQuery, EntityPage } from '../../../ports/namespace-reader.js';
import type {
  CombineSuitesRequest,
  PreviewRunRequest,
  RunConfig,
  RunPreview,
  SuiteCombination,
} from '@beetle/contracts/api';
import type { SettingsCommand, SettingsChange } from '../../../ports/settings.js';
import type { SettingsIdentity } from '../../../ports/settings-reader.js';
import type { InstallationRecord } from '../../../domain/settings/index.js';
import type { SemanticField } from '../../../domain/namespaces/index.js';
import type { RunProblem } from '../../../domain/environments/index.js';

export const STORAGE_ERROR_CODES = Object.freeze([
  'invalid_input',
  'invalid_value',
  'not_found',
  'conflict',
  'capacity_unavailable',
  'search_too_broad',
  'search_indexing',
  'queue_full',
  'closed',
  'unavailable',
  'internal',
  'owned',
  'schema_newer',
  'read_only',
  'protected_dependency',
  'pin_limit',
  'run_active',
  'organization_has_active_workspaces',
  'namespace_unfinished',
  'namespace_not_empty',
  'run_pinned',
  'cleanup_in_progress',
  'folder_name_conflict',
  'organization_slug_conflict',
  'workspace_name_conflict',
  'suite_name_conflict',
  'suite_not_empty',
  'folder_depth',
  'suite_input_total',
  'suite_input_rows',
  'suite_too_large',
  'export_files_too_large',
  'attempt_set_aside',
  'agent_not_allowed',
  'agent_label_required',
  'personal_agents_off',
  'snapshot_target',
  'snapshot_prod',
  'agent_limit',
  'personal_agent_limit',
  'personal_agent_total',
  'environment_problems',
  'environment_changed',
  'environment_name_conflict',
  'environment_limit',
  'environment_person_only',
  'environment_run_person_only',
  'environment_admins_only',
  'environment_account_run_active',
  'environment_personal_agent',
  'environment_local_person',
  'answer_too_large',
  'retention_previews_full',
] as const);
export type ErrorCode = (typeof STORAGE_ERROR_CODES)[number];
export class StorageError extends Error {
  constructor(
    readonly code: ErrorCode,
    /** Closed settings leaf pointers carried from a settings refusal; empty otherwise. */
    readonly fields: readonly SemanticField[] = [],
    options?: ErrorOptions,
    /** The largest agent's size, on a start refused because no agent can hold the run. */
    readonly largest?: RunSize,
    /** The output limits of a start whose recordings have no room. */
    readonly room?: OutputRoom,
  ) {
    super(`Storage ${code}`, options);
    this.name = 'StorageError';
  }
}
/** A run that cannot start in an environment: one entry for each field that stops it. */
export class RunRefused extends StorageError {
  constructor(readonly problems: readonly RunProblem[]) {
    super('environment_problems');
  }
}
/** Cause of a startup that made no open or migration progress for 5 s: slow or stalled storage. */
export class StartupTimeout extends Error {
  readonly code = 'startup_timeout';

  constructor() {
    super('Metadata startup made no progress');
    this.name = 'StartupTimeout';
  }
}
import type { RuntimeObservation } from '../../../ports/runtime.js';
export type { RuntimeObservation } from '../../../ports/runtime.js';
export type SettingsView = InstallationSettings | OrganizationSettings | WorkspaceSettings;
export type Operation =
  | { kind: 'getOrganizationOverview'; query: OrganizationOverviewQuery }
  | NamespaceDeletionOperation
  | NamespaceBlockersOperation
  | RetirementPreviewOperation
  | RetentionOperation
  | BackendSettlementOperation
  | HistoryOperation
  | { kind: 'getWorkspaceOverview'; query: OverviewQuery }
  | ExportOperation
  | LocalSessionOperation
  | AccessOperation
  | AgentOperation
  | EnvironmentOperation
  | OutputDeletionOperation
  | AbsenceOperation
  | ChartJobOperation
  | LiveHistoryOperation
  | { kind: 'outputFinalize'; request: OutputFinalizationRequest }
  | { kind: 'outputClaimArtifact' | 'outputBeginPublication' | 'outputRecordDamage'; request: OutputArtifactClaim }
  | { kind: 'outputRecordProgress' | 'outputRecordPublication'; request: OutputArtifactProgress }
  | { kind: 'outputScan'; query: EventScan }
  | { kind: 'outputLoad'; binding: EventBinding }
  | { kind: 'outputReadSource'; binding: EventBinding }
  | { kind: 'outputAdopt'; request: OutputAdoptRequest }
  | { kind: 'eventScan'; query: EventScan }
  | { kind: 'eventLoad'; binding: EventBinding }
  | { kind: 'eventIngest'; request: EventIngestRequest }
  | { kind: 'eventConfirmAck'; request: EventAckRequest }
  | { kind: 'eventProblem'; request: EventProblemRequest }
  | { kind: 'eventClose'; binding: EventBinding }
  | { kind: 'eventConfirmClosure'; request: EventClosureAck }
  | { kind: 'dispatchScan'; query: DispatchScan }
  | { kind: 'dispatchReadOffer'; key: DispatchKey }
  | { kind: 'dispatchClaim'; key: DispatchKey }
  | { kind: 'dispatchObserve'; request: DispatchObservationRequest }
  | { kind: 'run'; command: RunCommand | RetryRunCommand }
  | { kind: 'cancelRun'; command: CancelRunCommand }
  | { kind: 'runNote'; command: SetRunNoteCommand }
  | { kind: 'runPin'; command: RunPinCommand }
  | { kind: 'clearRunSetAside'; command: ClearRunSetAsideCommand }
  | { kind: 'getRun'; key: RunKey }
  | { kind: 'getRunConfig'; key: RunKey }
  | { kind: 'previewRun'; request: PreviewRunRequest }
  | { kind: 'getRunResult'; key: RunKey }
  | { kind: 'getRunExecution'; key: RunKey }
  | { kind: 'getRunEvents'; query: RunEventsQuery }
  | StatusOperation
  | { kind: 'listRunArtifacts'; query: RunArtifactListQuery }
  | { kind: 'getRunArtifact'; key: RunArtifactKey }
  | { kind: 'getRunStoppedHistory'; key: RunAttemptReadKey }
  | { kind: 'listRuns'; query: RunList }
  | { kind: 'input'; command: InputCommand }
  | { kind: 'advanceInput'; command: InputAdvance }
  | { kind: 'getInput'; key: InputKey }
  | { kind: 'listInputs'; query: InputList }
  | { kind: 'recoverInputs'; query: InputRecoveryPage }
  | { kind: 'inputStorage' }
  | { kind: 'listInputUsage'; query: InputUsageQuery }
  | { kind: 'recordInputShape'; shape: InputShapeRecord }
  | { kind: 'suite'; command: SuiteCommand }
  | { kind: 'getSuite'; key: SuiteKey }
  | { kind: 'getRevision'; key: SuiteKey }
  | { kind: 'listSuites'; query: SuiteList }
  | { kind: 'listRevisions'; query: RevisionList }
  | { kind: 'combineSuites'; request: CombineSuitesRequest }
  | { kind: 'namespace'; command: NamespaceCommand }
  | { kind: 'settings'; command: SettingsCommand }
  | { kind: 'get'; key: EntityKey }
  | { kind: 'list'; query: ListQuery }
  | { kind: 'getSettings'; scope: SettingsScope }
  | { kind: 'getSettingsIdentity'; scope: SettingsScope }
  | { kind: 'runtime'; runtime: RuntimeObservation | null; agent?: string | undefined }
  | { kind: 'close' };
export type Value =
  | OrganizationOverview
  | DeletionReceipt
  | NamespaceBlockers
  | WorkspaceRetirementPreview
  | RetentionValue
  | HistoryJobRetirement
  | BackendSettlementValue
  | RunHistoryJob[]
  | RunHistorySummary
  | WorkspaceOverview
  | ExportValue
  | LocalSessionRecord
  | OutputDeletionValue
  | PublishedArtifactRead
  | RunExecutionSnapshot
  | OutputAbsenceState
  | OutputAbsenceFinalizationReply
  | ClaimedChartJob
  | LiveHistoryValue
  | number
  | OutputFinalizationReply
  | OutputFileRecord
  | OutputCustodyState
  | OutputPage
  | Owned<SourceEnvelope>
  | EventPage
  | EventCursorState
  | EventClosureState
  | EventIngestResult
  | DispatchPage
  | DispatchOffer
  | DispatchClaim
  | DispatchObservation
  | Run
  | RunPinReceipt
  | RunConfig
  | RunPreview
  | SuiteCombination
  | RunSetAsideClearanceOutcome
  | RunPage
  | RunResultSnapshot
  | RunEventPage
  | PoolUsageFacts
  | RunQueueFacts
  | UnfinishedWorkFacts
  | MetadataUpgradeFacts
  | RunArtifactPage
  | LiveMetricHistory
  | RunStoppedHistory
  | InputRecord
  | InputReceipt
  | InputPage
  | InputStorage
  | InputUsagePage
  | Suite
  | SuiteRevision
  | SuitePage
  | SuiteRevisionPage
  | Organization
  | Workspace
  | Folder
  | SettingsChange
  | SettingsView
  | SettingsIdentity
  | EntityPage
  | null;
export type Command = Operation & { messageId: number };
export type Reply =
  | { kind: 'progress' }
  | { kind: 'ready' }
  | { kind: 'startup_error'; code: ErrorCode }
  | { kind: 'result'; messageId: number; ok: true; value: Value }
  | {
      kind: 'result';
      messageId: number;
      ok: false;
      code: ErrorCode;
      fields?: SemanticField[];
      largest?: RunSize;
      room?: OutputRoom;
      problems?: RunProblem[];
    };
export interface Bootstrap {
  installation: InstallationRecord;
  runtime: RuntimeObservation | null;
  runtimeTtlMs?: number;
  runs?: RunConfiguration;
  exports?: ExportConfiguration;
}
