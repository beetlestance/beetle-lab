import { normalizedRunNote } from '../../../application/runs/index.js';
import { reserveCleanupControl } from './cleanup-control/index.js';
import { checkExecutionQueue } from './execution-queue.js';
import { checkRevisionPins } from './revision-pins.js';
import { insertExecutionIntent } from './execution-intents.js';
import type { DatabaseSync } from 'node:sqlite';
import { encodeJson } from '@beetle/contracts';
import type { Offer } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { Run } from '@beetle/contracts/api';
import type { RunCommand } from '../../../ports/runs.js';
import { requireRule } from '../../../domain/namespaces/index.js';
import { lower } from './input-values.js';
import { normalizedScope } from './suites.js';
import type { Suites } from './suites.js';
import type { Settings } from './settings.js';
import type { RunConfiguration, RunProfilePin } from '../execution-profiles/index.js';
import { checkedRunConfiguration } from '../execution-profiles/index.js';
import { makeRunOffer } from './run-offer.js';
import { insertAttemptTarget, readSuiteUsage } from './run-usage.js';
import { requestLimits, sizeRun } from '../../../domain/settings/index.js';

/** Called only inside Store's existing receipt-first immediate transaction. */
export class Runs {
  private readonly config: RunConfiguration;
  constructor(
    private readonly db: DatabaseSync,
    private readonly suites: Suites,
    private readonly settings: Settings,
    config: RunConfiguration,
  ) {
    this.config = checkedRunConfiguration(config);
  }
  create(command: RunCommand): Run {
    const scope = normalizedScope(command.request.scope);
    this.suites.workspace(scope);
    const revision = this.suites.getRevision({ scope, id: command.request.revisionId }, 'omit');
    checkRevisionPins(this.db, revision);
    // Decision 036: CPU and memory in the request are accepted for older clients and ignored;
    // the remaining limits (processes, time, output) are still honoured within the ceilings.
    const limits = requestLimits(command.request.budget);
    const resolved = this.settings.resolveRun(scope, {
      engineProfile: command.request.engineProfile,
      ...(Object.keys(limits).length === 0 ? {} : { budget: limits }),
    });
    const sizing = sizeRun({
      capacity: resolved.capacity,
      ceilings: resolved.ceilings,
      policy: command.request.executionPolicy,
      history: readSuiteUsage(this.db, scope, revision.suiteId),
    });
    const profile = this.config.profiles.find((pin) => pin.engine.profileId === resolved.defaults.engineProfile);
    requireRule(profile !== undefined, 'capacity_unavailable');
    requireRule(profile.engine.id === revision.engineId && profile.engine.configVersion === revision.configVersion);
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
      budget: { ...resolved.defaults.budget, ...sizing.budget },
      executionPolicy: command.request.executionPolicy,
      settingsVersions: resolved.versions,
    };
    requireRule(validateApi('Run', run).ok);
    const offer = makeRunOffer(run, revision, profile);
    this.insert(run, offer, profile);
    insertAttemptTarget(this.db, run.activeAttemptId, revision.config);
    const note = normalizedRunNote(command.request.note ?? null);
    if (note !== null)
      this.db
        .prepare(
          'INSERT INTO run_notes(run_id,organization_id,workspace_id,version,note,updated_at) VALUES(?,?,?,1,?,?)',
        )
        .run(run.id, scope.organizationId, scope.workspaceId, note, command.requestedAt);
    // The persisted snapshot stays pure intent; the response carries the fresh read annotations.
    return {
      ...run,
      note,
      noteVersion: note === null ? 0 : 1,
      noteUpdatedAt: note === null ? null : command.requestedAt,
      startedAt: null,
      finishedAt: null,
      pinned: false,
    };
  }
  private insert(run: Run, offer: string, profile: RunProfilePin): void {
    const parsedOffer = JSON.parse(offer) as Offer;
    const intentDigest = parsedOffer.intentDigest;
    this.db
      .prepare(
        `INSERT INTO runs(id,organization_id,workspace_id,suite_id,revision_id,active_attempt_id,
      version,state,outcome,validation_status,cancellation_requested,reason,requested_at,snapshot_json)
      VALUES(?,?,?,?,?,?,1,'queued','pending','pending',0,NULL,?,?)`,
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
    this.db
      .prepare('INSERT INTO dispatch_outbox(attempt_id,intent_digest) VALUES(?,?)')
      .run(run.activeAttemptId, intentDigest);
  }
}
