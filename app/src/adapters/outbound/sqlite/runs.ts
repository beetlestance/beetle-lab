import { normalizedRunNote } from '../../../application/runs/index.js';
import { actingUser, attributedOne, recordAttribution } from './access/attribution.js';
import { reserveCleanupControl } from './cleanup-control/index.js';
import { checkExecutionQueue } from './execution-queue.js';
import { requireDatasetRows } from './dataset-rows.js';
import { checkRevisionPins } from './revision-pins.js';
import { insertExecutionIntent } from './execution-intents.js';
import type { SqlConnection } from './connection.js';
import { isOwnMachine } from '@beetle/contracts/recordings';
import type { RecordingChoice, RecordingPaths } from '@beetle/contracts/recordings';
import { writeNoteGrams } from '../postgres/grams.js';
import { encodeJson } from '@beetle/contracts';
import type { Offer } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { Budget, Run, SuiteRevision, WorkspaceScope } from '@beetle/contracts/api';
import type { RetryRunCommand, RunCommand } from '../../../ports/runs.js';
import { requireRule } from '../../../domain/namespaces/index.js';
import { lower } from './input-values.js';
import { StorageError } from './protocol.js';
import { normalizedScope } from './suites.js';
import type { Suites } from './suites.js';
import type { Settings } from './settings.js';
import type { RunConfiguration, RunProfilePin } from '../execution-profiles/index.js';
import { checkedRunConfiguration } from '../execution-profiles/index.js';
import { makeRunOffer } from './run-offer.js';
import { insertAttemptTarget, readSuiteUsage } from './run-usage.js';
import { resizeRetry, sizeNewRun } from './run-sizing.js';
import { fitAgents, recordingRoom, requestLimits } from '../../../domain/settings/index.js';
import type { RunSize } from '../../../domain/settings/index.js';
import { agentSizes } from './agents/sizes.js';
import { chooseAgent, demandOf } from './agents/demand.js';
import type { AgentDemand } from '../../../domain/runs/agent-choice.js';
import { requireReadable } from './run-config.js';
import { admitEnvironment, environmentDemand, retryEnvironment } from './run-admission.js';
import { refused } from './run-environment.js';
import { needsStoredSecrets, secretAgentProblems } from './secret-agents.js';
import { auditSecretUse } from './secret-audit.js';
import { prodAddressProblems } from './run-prod.js';
import type { RunValue } from '../../../domain/environments/index.js';
import { readRetrySource, requireBudgetFits, requireSameRevision, retriedRun } from './run-retry.js';

function queuedReply(run: Run, note: string | null): Run {
  return {
    retryOf: null,
    ...run,
    note,
    noteVersion: note === null ? 0 : 1,
    noteUpdatedAt: note === null ? null : run.requestedAt,
    startedAt: null,
    finishedAt: null,
    pinned: false,
  };
}

/** Decision 084: a heap snapshot holds the service's data, so only a local service gives one. */
function requireSnapshotTarget(config: { target?: unknown }, choice: RecordingChoice | undefined): void {
  if (choice?.heapSnapshot === true && !(typeof config.target === 'string' && isOwnMachine(config.target)))
    throw new StorageError('snapshot_target');
}

/** One receipt-first mutation admits both a new Run and a retry (decision 050). */
export function admitRun(
  runs: { create(command: RunCommand): Run; retry(command: RetryRunCommand): Run },
  command: RunCommand | RetryRunCommand,
): Run {
  return command.kind === 'retryRun' ? runs.retry(command) : runs.create(command);
}

/** Called only inside Store's existing receipt-first immediate transaction. */
export class Runs {
  private readonly config: RunConfiguration;
  constructor(
    private readonly db: SqlConnection,
    private readonly suites: Suites,
    private readonly settings: Settings,
    config: RunConfiguration,
  ) {
    this.config = checkedRunConfiguration(config);
  }
  /**
   * Decision 050: a new Run from the source Run's recorded revision, profile, budget, policy and
   * settings snapshot. Current settings are read only to admit it, never to change its inputs.
   */
  retry(command: RetryRunCommand): Run {
    const scope = normalizedScope(command.request.scope);
    this.suites.workspace(scope);
    const source = readRetrySource(this.db, scope, command.retryOf);
    const saved = this.suites.getRevision({ scope, id: source.revisionId }, 'omit');
    requireSameRevision(source, saved);
    checkRevisionPins(this.db, saved);
    const { copied, revision } = this.retried(scope, source, saved, command.request.expectedDigest);
    requireDatasetRows(this.db, scope, revision.config);
    const admitted = this.settings.resolveRun(scope, { engineProfile: source.engine.profileId });
    const resized = resizeRetry(source, revision.config, this.allowed(admitted));
    requireBudgetFits(resized.budget, admitted);
    // The retry keeps the source's choice, and whoever retries must be allowed to make it.
    const suite = { workspaceId: scope.workspaceId, suiteId: source.suiteId };
    const runOn = chooseAgent(this.db, suite, (copied ? copied.asked : source.runOn) ?? undefined, copied?.demand);
    const demand = demandOf(this.db, suite, runOn ?? null, actingUser(), copied?.demand);
    this.fit(source.budget, source.budget, demand);
    this.requireSecretAgent(revision.config, demand);
    const profile = this.profile(source.engine.profileId, revision);
    checkExecutionQueue(this.db, this.config.pendingLimit);
    const retried = retriedRun(source, {
      id: command.id,
      attemptId: command.attemptId,
      requestedAt: command.requestedAt,
      requestedBy: this.settings.administratorName(),
      engine: profile.engine,
      runOn,
    });
    const run = { ...retried, ...resized, ...(copied ? { environment: copied.environment } : {}) };
    requireRule(validateApi('Run', run).ok);
    this.insert(run, makeRunOffer(run, revision, profile), profile, copied?.values);
    insertAttemptTarget(this.db, run.activeAttemptId, revision.config);
    recordAttribution(this.db, 'run', run.id);
    return attributedOne(this.db, 'run', queuedReply(run, null), 'requestedBy');
  }
  /** What a retry runs: the source's stored configuration, or the revision's own for a run without environment. */
  private retried(
    scope: WorkspaceScope,
    source: ReturnType<typeof readRetrySource>,
    saved: SuiteRevision,
    expected: string | undefined,
  ) {
    if (!source.environment) {
      this.requireNoProdAddress(scope, saved);
      return { copied: null, revision: saved };
    }
    const copied = retryEnvironment(this.db, this.suites, source, saved, expected);
    return { copied, revision: { ...saved, config: copied.config, inputManifest: copied.inputManifest } };
  }
  private requireNoProdAddress(scope: WorkspaceScope, revision: SuiteRevision): void {
    const run = { revision, target: revision.config.target, type: null };
    const problems = prodAddressProblems(this.db, this.suites, scope, run);
    if (problems.length) throw refused(problems);
  }
  /** The trusted installed pin for a profile, bound to the revision's engine and config version. */
  private profile(profileId: string, revision: SuiteRevision): RunProfilePin {
    const profile = this.config.profiles.find((pin) => pin.engine.profileId === profileId);
    requireRule(profile !== undefined, 'capacity_unavailable');
    requireRule(profile.engine.id === revision.engineId && profile.engine.configVersion === revision.configVersion);
    return profile;
  }
  /** Never more than one agent that may run the suite can hold; what was asked for is refused instead. */
  private fit(size: RunSize, requested: Partial<RunSize> | undefined, demand: AgentDemand) {
    const { pool } = this.settings.capacity().installation.values;
    return fitAgents(size, requested, agentSizes(this.db, demand, pool));
  }
  create(command: RunCommand): Run {
    const scope = normalizedScope(command.request.scope);
    this.suites.workspace(scope);
    const saved = this.suites.getRevision({ scope, id: command.request.revisionId }, 'omit');
    checkRevisionPins(this.db, saved);
    const bound = admitEnvironment(this.db, this.suites, scope, saved, command.request);
    // With an environment, everything below is made from the resolved configuration.
    const revision = bound?.revision ?? saved;
    requireDatasetRows(this.db, scope, revision.config);
    // Decision 036, amended: what the request names is reserved as asked (CPU and memory within an
    // agent's size); the rest is sized from the suite's runs and its load plan.
    const resolved = this.admittedSettings(scope, command.request);
    const allowed = this.allowed(resolved);
    const sized = sizeNewRun({
      config: revision.config,
      choice: command.request.recordings,
      requested: command.request.budget,
      capacity: resolved.capacity,
      allowed,
      policy: command.request.executionPolicy,
      history: readSuiteUsage(this.db, scope, revision.suiteId, bound?.run.id ?? null),
      revisionId: revision.id,
    });
    const { runOn, size } = this.placed(scope, revision.suiteId, bound, command.request, sized.size);
    requireSnapshotTarget(revision.config, command.request.recordings);
    const room = recordingRoom(
      sized.outputBytes,
      revision.config.recordings as RecordingPaths | undefined,
      command.request.recordings,
      allowed.outputBytes,
    );
    const profile = this.profile(resolved.defaults.engineProfile, revision);
    checkExecutionQueue(this.db, this.config.pendingLimit);
    const run: Run = {
      id: lower(command.id),
      scope,
      version: 1,
      suiteId: revision.suiteId,
      revisionId: revision.id,
      revisionDigest: revision.digest,
      requestedAt: command.requestedAt,
      requestedBy: this.settings.administratorName(),
      state: 'queued',
      outcome: 'pending',
      validationStatus: 'pending',
      activeAttemptId: lower(command.attemptId),
      cancellationRequested: false,
      reason: null,
      engine: profile.engine,
      budget: { ...resolved.defaults.budget, ...size, timeoutMs: sized.timeoutMs, outputBytes: room.outputBytes },
      sizing: sized.sizing,
      ...(room.recordings ? { recordings: room.recordings } : {}),
      executionPolicy: command.request.executionPolicy,
      settingsVersions: resolved.versions,
      ...(runOn ? { runOn } : {}),
      ...(bound ? { environment: bound.run } : {}),
    };
    requireRule(validateApi('Run', run).ok);
    const offer = makeRunOffer(run, revision, profile);
    this.insert(run, offer, profile, bound?.resolution.values);
    insertAttemptTarget(this.db, run.activeAttemptId, revision.config);
    const note = this.firstNote(run, command.request.note);
    recordAttribution(this.db, 'run', run.id);
    // The persisted snapshot stays pure intent; the response carries the fresh read annotations.
    return attributedOne(this.db, 'run', queuedReply(run, note), 'requestedBy');
  }
  /** Where the run goes and what of the asked size an agent there can hold. */
  private placed(
    scope: WorkspaceScope,
    suiteId: string,
    bound: ReturnType<typeof admitEnvironment>,
    request: RunCommand['request'],
    budget: RunSize,
  ) {
    const suite = { workspaceId: scope.workspaceId, suiteId };
    const demand = bound && environmentDemand(bound.environment);
    const runOn = chooseAgent(this.db, suite, bound ? (bound.agent ?? undefined) : request.runOn, demand);
    const agents = demandOf(this.db, suite, runOn ?? null, actingUser(), demand);
    const size = this.fit(budget, request.budget, agents);
    if (bound) this.requireSecretAgent(bound.revision.config, agents);
    return { runOn, size };
  }
  private requireSecretAgent(config: SuiteRevision['config'], demand: AgentDemand): void {
    if (!needsStoredSecrets(config.secrets)) return;
    const problems = secretAgentProblems(this.db, this.settings, demand);
    if (problems.length) throw refused(problems);
  }
  private allowed(resolved: { readonly ceilings: Budget; readonly defaults: { readonly budget: Budget } }) {
    const pool = this.settings.capacity().installation.values.pool;
    return {
      ceilings: resolved.ceilings,
      defaults: resolved.defaults.budget,
      outputBytes: Math.min(resolved.ceilings.outputBytes, pool.outputBytes),
    };
  }
  private admittedSettings(scope: WorkspaceScope, request: RunCommand['request']) {
    const limits = requestLimits(request.budget);
    return this.settings.resolveRun(scope, {
      engineProfile: request.engineProfile,
      ...(Object.keys(limits).length === 0 ? {} : { budget: limits }),
    });
  }
  private firstNote(run: Run, sent: string | null | undefined): string | null {
    const note = normalizedRunNote(sent ?? null);
    if (note === null) return null;
    const { organizationId, workspaceId } = run.scope;
    this.db
      .prepare('INSERT INTO run_notes(run_id,organization_id,workspace_id,version,note,updated_at) VALUES(?,?,?,1,?,?)')
      .run(run.id, organizationId, workspaceId, note, run.requestedAt);
    writeNoteGrams(this.db, { ...run.scope, runId: run.id }, note, { kind: 'insert' });
    return note;
  }
  private insert(run: Run, offer: string, profile: RunProfilePin, values?: readonly RunValue[]): void {
    const parsedOffer = JSON.parse(offer) as Offer;
    const intentDigest = parsedOffer.intentDigest;
    requireReadable(run, parsedOffer, values ?? []);
    this.db
      .prepare(
        `INSERT INTO runs(id,organization_id,workspace_id,suite_id,revision_id,active_attempt_id,
      version,state,outcome,validation_status,cancellation_requested,reason,requested_at,snapshot_json,run_on_json,
      environment_id,environment_version,environment_values_json)
      VALUES(?,?,?,?,?,?,1,'queued','pending','pending',0,NULL,?,?,?,?,?,?)`,
      )
      .run(
        run.id,
        run.scope.organizationId,
        run.scope.workspaceId,
        run.suiteId,
        run.revisionId,
        run.activeAttemptId,
        run.requestedAt,
        encodeJson(run, 65536),
        run.runOn ? encodeJson(run.runOn, 512) : null,
        run.environment?.id ?? null,
        run.environment?.version ?? null,
        values ? encodeJson(values, 1048576) : null,
      );
    this.db
      .prepare(
        `INSERT INTO attempts(id,run_id,organization_id,workspace_id,ordinal,intent_digest,offer_json,registry_json,state,foundation_owned)
      VALUES(?,?,?,?,1,?,?,?,'offered',1)`,
      )
      .run(
        run.activeAttemptId,
        run.id,
        run.scope.organizationId,
        run.scope.workspaceId,
        intentDigest,
        offer,
        encodeJson(profile, 32768),
      );
    reserveCleanupControl(
      this.db,
      {
        runId: run.id,
        attemptId: run.activeAttemptId,
        organizationId: run.scope.organizationId,
        workspaceId: run.scope.workspaceId,
      },
      () => {
        const pool = this.settings.chain({ kind: 'installation' }).installation.values.pool;
        return { allocationBytes: pool.storageBytes, reserveBytes: pool.freeSpaceReserveBytes };
      },
    );
    insertExecutionIntent(this.db, run, parsedOffer, profile);
    auditSecretUse(this.db, run, parsedOffer);
    this.db
      .prepare('INSERT INTO dispatch_outbox(attempt_id,intent_digest) VALUES(?,?)')
      .run(run.activeAttemptId, intentDigest);
  }
}
