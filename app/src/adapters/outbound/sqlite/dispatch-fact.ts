import { StorageError } from './protocol.js';
import { storedFlag, storedInteger, storedRecord, storedTimestamp, storedUuid } from './stored-values.js';

export interface DispatchFact {
  attempt_id: string;
  run_id: string;
  organization_id: string;
  workspace_id: string;
  intent_digest: string;
  queue_order: number | null;
  profile_alias: string;
  registry_digest: string;
  cpu_millis: number;
  memory_bytes: number;
  pids: number;
  timeout_ms: number;
  output_bytes: number;
  staging_bytes: number;
  mode: 'parallel' | 'isolated';
  target: string | null;
  state: string;
  current_attempt: number;
  cancellation_requested: number;
  version: number;
  generation: number | null;
  foundation_owned: number;
  attempt_marker: string | null;
  outbox_marker: string | null;
  possible_delivery: number | null;
  first_delivery_at: string | null;
  record_id: string | null;
  execution_charged: number | null;
  acknowledged_generation: number | null;
  journal_authority: string | null;
  delivery_attempt_id: string | null;
  snapshot_present: number;
  output_id: string | null;
  storage_bytes: number;
  maximum_payload_bytes: number | null;
  metadata_bytes: number | null;
  charged_bytes: number | null;
}

/**
 * Structural check of one joined dispatch row before admission, capacity or target
 * decisions read it. Columns from LEFT JOINed tables may be NULL; a present value must
 * have its stored type and bound. Custody cross-checks stay in dispatch-candidates.ts.
 */
export function captureDispatchFact(input: unknown): DispatchFact {
  const row = storedRecord(input);
  storedUuid(row.attempt_id);
  storedUuid(row.run_id);
  storedUuid(row.organization_id);
  storedUuid(row.workspace_id);
  hex64(row.intent_digest);
  nullable(row.queue_order, (value) => storedInteger(value, 1));
  nullable(row.profile_alias, (value) => text(value, 1, 128));
  nullable(row.registry_digest, hex64);
  for (const key of ['cpu_millis', 'memory_bytes', 'pids', 'timeout_ms', 'output_bytes', 'staging_bytes'])
    nullable(row[key], (value) => storedInteger(value));
  nullable(row.mode, (value) => {
    if (value !== 'parallel' && value !== 'isolated') throw new StorageError('unavailable');
  });
  nullable(row.target, (value) => text(value, 1, 4096));
  nullable(row.storage_bytes, (value) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER)
      throw new StorageError('unavailable');
  });
  text(row.state, 1, 32);
  storedFlag(row.current_attempt);
  storedFlag(row.cancellation_requested);
  storedInteger(row.version);
  nullable(row.generation, (value) => storedInteger(value, 1, 1));
  storedFlag(row.foundation_owned);
  nullable(row.attempt_marker, (value) => text(value, 1, 45));
  nullable(row.outbox_marker, (value) => text(value, 1, 45));
  nullable(row.possible_delivery, storedFlag);
  nullable(row.first_delivery_at, storedTimestamp);
  nullable(row.record_id, storedUuid);
  nullable(row.execution_charged, storedFlag);
  nullable(row.acknowledged_generation, (value) => storedInteger(value, 1, 1));
  nullable(row.journal_authority, (value) => text(value, 36, 36));
  nullable(row.delivery_attempt_id, (value) => text(value, 1, 45));
  storedFlag(row.snapshot_present);
  nullable(row.output_id, storedUuid);
  for (const key of ['maximum_payload_bytes', 'metadata_bytes', 'charged_bytes'])
    nullable(row[key], (value) => storedInteger(value));
  return row as unknown as DispatchFact;
}

function nullable(value: unknown, check: (value: unknown) => unknown): void {
  if (value !== null) check(value);
}
function text(value: unknown, minimum: number, maximum: number): void {
  if (typeof value !== 'string') throw new StorageError('unavailable');
  const bytes = Buffer.byteLength(value);
  if (bytes < minimum || bytes > maximum) throw new StorageError('unavailable');
}
function hex64(value: unknown): void {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new StorageError('unavailable');
}
