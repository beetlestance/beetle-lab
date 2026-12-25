import type { Run, RunQueueStatus } from '@beetle/contracts/api';
import type { ExportConfiguration } from '../../../ports/exports.js';
import type { SqlConnection } from './connection.js';
import { encodeJson, RUNNER_MAXIMUM_OFFER_BYTES } from '@beetle/contracts';
import type { DispatchKey, DispatchClaim, DispatchScan, DispatchPage, DispatchOffer } from '../../../ports/dispatch.js';
import { DISPATCH_PAGE_BYTES } from '../../../ports/dispatch.js';
import type { RunConfiguration } from '../../../ports/runs.js';
import { nextVersion, requireRule } from '../../../domain/namespaces/index.js';
import { checkedRunConfiguration } from '../execution-profiles/index.js';
import type { Settings } from './settings.js';
import { transaction } from './transaction.js';
import { captureDispatchKey } from './dispatch-values.js';
import { captureDispatchOfferReply } from './dispatch-offer-reply.js';
import { boundedCopy } from './input-values.js';
import {
  originalFact,
  runCapacityFact,
  pendingFacts,
  chargedFacts,
  factKey,
  retainedClaim,
  orderOf,
} from './dispatch-candidates.js';
import type { DispatchFact } from './dispatch-candidates.js';
import { Placement } from './dispatch-placement.js';
import { captureScan, comparePosition, encodeCursor, decodeCursor } from './dispatch-cursors.js';
import { reserveRunOutput } from './output-reservations.js';
import { StorageError } from './protocol.js';
import { hostSnapshot } from './agents/run-host.js';
import { cancelDisallowedAccountRun } from './service-account-runs.js';
import { cancelProdSnapshot } from './snapshot-rule.js';

class CapacityLost extends Error {}
function eligibility(placed: ReturnType<Placement['evaluate']>) {
  return placed.kind === 'ready' ? { kind: 'ready' as const } : placed;
}
function position(row: DispatchFact) {
  return { order: orderOf(row), id: row.attempt_id };
}
/** Each entrypoint owns its transaction; Store must delegate without nesting. */
export class DispatchClaims {
  private readonly config: RunConfiguration;
  constructor(
    private readonly db: SqlConnection,
    private readonly settings: Settings,
    config: RunConfiguration,
    private readonly exports: ExportConfiguration = { profiles: [], pendingLimit: 4096 },
  ) {
    this.config = checkedRunConfiguration(config);
  }
  /** Advisory individual capacity and active isolation; the queue read owns the transaction. */
  capacityBlock(run: Run): Pick<RunQueueStatus, 'capacityBlockReason' | 'outputSpace'> {
    const row = runCapacityFact(this.db, run);
    if (!row || row.foundation_owned !== 1 || row.queue_order === null)
      return { capacityBlockReason: 'ownership_unknown' };
    const placement = this.placement();
    const capacityBlockReason = placement.reason(row);
    const outputSpace = capacityBlockReason === 'output_unavailable' ? placement.outputSpace(row) : undefined;
    return { capacityBlockReason, ...(outputSpace ? { outputSpace } : {}) };
  }
  private placement(): Placement {
    return new Placement(this.db, this.settings, this.config, this.exports);
  }
  scan(input: DispatchScan): DispatchPage {
    const query = captureScan(input);
    return transaction(this.db, () => this.page(query));
  }
  private page(query: DispatchScan): DispatchPage {
    const installation = this.settings.capacity().installation.id;
    const rows = query.lane === 'queued' ? pendingFacts(this.db) : chargedFacts(this.db);
    const sorted = rows.sort((a, b) => comparePosition(position(a), position(b)));
    const cursor =
      query.cursor === undefined
        ? {
            installation,
            lane: query.lane,
            upper: sorted.length === 0 ? { order: 0, id: '' } : position(sorted.at(-1)!),
            after: { order: 0, id: '' },
          }
        : decodeCursor(query.cursor, installation, query.lane);
    const remaining = sorted.filter(
      (row) => comparePosition(position(row), cursor.after) > 0 && comparePosition(position(row), cursor.upper) <= 0,
    );
    const placement = query.lane === 'queued' ? this.placement() : null;
    const items = remaining.slice(0, query.limit).map((row) => {
      const retained = retainedClaim(row);
      if (query.lane === 'reconcile' && retained === null) throw new StorageError('unavailable');
      return {
        key: factKey(row),
        order: orderOf(row),
        after: encodeCursor({ ...cursor, after: position(row) }),
        eligibility:
          retained === 'unbound'
            ? { kind: 'blocked' as const, reason: 'ownership_unknown' as const }
            : retained !== null
              ? { kind: 'ready' as const }
              : eligibility(placement!.evaluate(row, rows)),
      };
    });
    return boundedCopy(
      { items, nextCursor: remaining.length > items.length ? items.at(-1)!.after : null },
      DISPATCH_PAGE_BYTES,
    );
  }
  readOffer(input: DispatchKey): DispatchOffer {
    const key = captureDispatchKey(input);
    return transaction(this.db, () => {
      const row = this.db
        .prepare(
          `SELECT length(CAST(a.offer_json AS BLOB)) bytes,
        CASE WHEN length(CAST(a.offer_json AS BLOB))<=2097152 THEN a.offer_json ELSE NULL END offer_json
        FROM attempts a JOIN runs r ON r.id=a.run_id AND r.organization_id=a.organization_id
        AND r.workspace_id=a.workspace_id
        WHERE a.id=? AND a.run_id=? AND a.organization_id=? AND a.workspace_id=? AND a.intent_digest=?`,
        )
        .get(
          key.attempt.attemptId,
          key.runId,
          key.attempt.organizationId,
          key.attempt.workspaceId,
          key.attempt.intentDigest,
        );
      requireRule(row !== undefined, 'not_found');
      requireRule(
        typeof row.bytes === 'number' && row.bytes <= RUNNER_MAXIMUM_OFFER_BYTES && typeof row.offer_json === 'string',
      );
      const result = captureDispatchOfferReply({ key, offer: JSON.parse(row.offer_json) as unknown }, key);
      requireRule(encodeJson(result.offer, RUNNER_MAXIMUM_OFFER_BYTES) === row.offer_json);
      return result;
    });
  }
  claim(input: DispatchKey): DispatchClaim {
    const key = captureDispatchKey(input);
    try {
      return transaction(this.db, () => boundedCopy(this.authorize(key), DISPATCH_PAGE_BYTES));
    } catch (error) {
      if (error instanceof CapacityLost) return { kind: 'blocked', reason: 'capacity_unknown' };
      throw error;
    }
  }
  private authorize(key: DispatchKey): DispatchClaim {
    const row = originalFact(this.db, key);
    if (row === undefined) return { kind: 'blocked', reason: 'not_queued' };
    const retained = retainedClaim(row);
    if (retained === 'unbound') return { kind: 'blocked', reason: 'ownership_unknown' };
    if (retained === 'acknowledged') return { kind: 'acknowledged', journalAuthority: row.journal_authority! };
    if (retained === 'replay') return { kind: 'replay', key, journalAuthority: row.journal_authority! };
    // Decision 094: the account's permission is asked again before the run can reach an agent.
    const run = { organizationId: row.organization_id, workspaceId: row.workspace_id, runId: row.run_id };
    if (cancelProdSnapshot(this.db, run) || cancelDisallowedAccountRun(this.db, run))
      return { kind: 'blocked', reason: 'not_queued' };
    const placed = this.placement().evaluate(row, pendingFacts(this.db));
    if (placed.kind === 'blocked') return placed;
    const authority = placed.runtime.journalAuthority;
    this.persist(key, row, placed, authority);
    // RuntimeCapacity returns the same frozen original only while its original lease remains valid.
    const current = placed.remote ? this.settings.remoteRuntime(placed.remote) : this.settings.capacity().runtime;
    if (current !== placed.runtime) throw new CapacityLost();
    return { kind: 'claimed', key, journalAuthority: authority };
  }
  private persist(
    key: DispatchKey,
    row: DispatchFact,
    { storage, runtime }: Extract<ReturnType<Placement['evaluate']>, { kind: 'ready' }>,
    authority: string,
  ): void {
    const version = nextVersion(row.version);
    this.db
      .prepare(
        `INSERT INTO execution_records(attempt_id,queue_order,run_id,organization_id,workspace_id,
      intent_digest,delivery_attempt_id,output_attempt_id,journal_authority,host_json) VALUES(?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        key.attempt.attemptId,
        row.queue_order!,
        key.runId,
        key.attempt.organizationId,
        key.attempt.workspaceId,
        key.attempt.intentDigest,
        key.attempt.attemptId,
        key.attempt.attemptId,
        authority,
        hostSnapshot(this.db, authority, runtime.host),
      );
    reserveRunOutput(this.db, key, storage);
    this.db
      .prepare('UPDATE dispatch_outbox SET possible_delivery=1,first_delivery_at=? WHERE attempt_id=?')
      .run(new Date().toISOString(), key.attempt.attemptId);
    this.db.prepare("UPDATE runs SET state='dispatching',version=? WHERE id=?").run(version, key.runId);
  }
}
