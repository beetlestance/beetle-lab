import { join } from 'node:path';
import { validatePrimitive } from '@beetle/contracts';
import { generationDigest, captureCapacityIncrease } from '@beetle/contracts/installation-generation';
import type { ConfigurationGeneration, CapacityIncrease } from '@beetle/contracts/installation-generation';
import type { RuntimeCeilings as ColdCeilings } from '../../../app/src/domain/settings/index.js';
import {
  readColdSettings,
  applyColdMemoryChange,
  applyColdOutputPoolChange,
  applyColdShareChange,
  applyColdRunTimeChange,
} from '../../../app/src/adapters/outbound/sqlite/cold-inspection/index.js';
import {
  RecoveryIO,
  RecoveryError,
  openColdSource,
  sourceLayout,
  nativeDatabase,
  checkDestination,
} from '../../recovery/offline.js';
import { capture, canonical, digest, check, requireInput } from '../src/capture.js';
import type { Captured } from '../src/capture.js';
import type { ProvisionRequest, ProvisionContext } from '../types.js';
import { ProvisionError, UpgradeBlockedError } from '../types.js';
import { openBoundMetadata, postgresReader } from '../upgrade/metadata-schema.js';
import type { PostgresConnection } from '../../../app/src/adapters/outbound/postgres/setup/index.js';
import type { SqlConnection } from '../../../app/src/adapters/outbound/sqlite/cold-inspection/index.js';
import { configNames, configurations, generationRequest } from '../src/configuration.js';
import { inspect } from '../src/inspection.js';
import { validateCommittedGeneration } from '../src/authority.js';
import { planMemoryChange, planOutputPoolChange, planRunTimeChange, planShareChange } from './policy.js';
import { machineShare } from './share.js';
import { filesFor, readState, publishState } from './state.js';
import type { State, PendingCapacityChange } from './state.js';
import type { PrivateFiles } from '../src/files.js';
const stranded = new Set<object>();
let active = false;
async function verifyBaseline(c: Captured, files: PrivateFiles, state: State, operationId: string): Promise<void> {
  const names = await files.names(join(c.request.root, 'config'), [
    ...configNames,
    'configuration-state.json',
    `.installation-${operationId}-prepare`,
    `.installation-${operationId}-commit`,
  ]);
  requireInput(configNames.every((name) => names.includes(name)));
  for (const name of configNames) {
    const bytes = await files.read(join(c.request.root, 'config', name), name === 'agent-token' ? 128 : 262144);
    requireInput(digest(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) === state.receipt.configDigests[name]);
  }
}
export async function effectiveRequest(c: Captured, files: PrivateFiles, state: State): Promise<ProvisionRequest> {
  if (!state.receipt.generation) return c.request;
  const decode = (value: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(value);
  return generationRequest(c, state.receipt, {
    agent: decode(await files.read(join(c.request.root, 'config/agent.json'))),
    installation: decode(await files.read(join(c.request.root, 'config/installation.json'))),
  });
}
function planFor(
  old: ProvisionRequest,
  expected: PendingCapacityChange['expectedSettings'],
  increase: CapacityIncrease,
  context: ProvisionContext,
) {
  if (increase.resource === 'share') return planShareChange(old, expected, increase.daemon, context);
  if (increase.resource === 'runTime') return planRunTimeChange(old, expected, increase.milliseconds, context);
  if (increase.resource === 'memory') return planMemoryChange(old, expected, increase.bytes, context);
  return planOutputPoolChange(old, expected, increase.bytes, context);
}
async function planned(
  c: Captured,
  files: PrivateFiles,
  state: State,
  expected: PendingCapacityChange['expectedSettings'],
  change: Pick<CapacityChangeInput, 'increase' | 'operationId'>,
): Promise<PendingCapacityChange> {
  const { increase, operationId } = change;
  const old = await effectiveRequest(c, files, state);
  const plan = planFor(old, expected, increase, c.context);
  const target = capture(plan.request, c.context);
  const facts = await inspect(target);
  const values = configurations(target, state.receipt.installationId, facts);
  const intent = {
    version: 1 as const,
    operationId,
    installationId: state.receipt.installationId,
    previousDigest: c.requestDigest,
    configurations: values as ConfigurationGeneration['configurations'],
    ...(!state.pending || state.pending.generation.increase ? { increase } : {}),
  };
  return {
    operationId,
    increase,
    expectedSettings: expected,
    generation: { ...intent, digest: generationDigest(intent, digest) },
  };
}
export interface MemoryChangeInput {
  readonly request: ProvisionRequest;
  readonly memoryBytes: number;
  readonly operationId: string;
}
export interface CapacityChangeInput {
  readonly request: ProvisionRequest;
  readonly increase: CapacityIncrease;
  readonly operationId: string;
}
interface CapacityChangeResult {
  installationId: string;
  operationId: string;
  status: 'changed' | 'unchanged';
  /** Present when the change also undid something the owner had set. */
  notice?: string;
}
interface Owners {
  readonly io: RecoveryIO;
  files?: PrivateFiles;
  source?: Awaited<ReturnType<typeof openColdSource>>;
  /** Plan P7: setup's session on the bound PostgreSQL schema, which the change writes instead. */
  postgres?: PostgresConnection;
  cleanupUnknown: boolean;
}
function completed(state: State, input: CapacityChangeInput): boolean {
  return !state.pending && state.receipt.generation?.operationId === input.operationId;
}
/** Plans (or resumes) the change, applies it in one metadata transaction, then publishes it. */
async function applyPlanned(
  c: Captured,
  owners: Owners,
  state: State,
  input: CapacityChangeInput,
  db: SqlConnection,
): Promise<{ state: State; pending: PendingCapacityChange }> {
  const files = owners.files!;
  const source = owners.source!;
  const expected = state.pending?.expectedSettings ?? readColdSettings(db, source.captured.installation);
  const pending = await planned(c, files, state, expected, input);
  if (state.pending) requireInput(canonical(state.pending) === canonical(pending));
  else {
    await publishState(c, state, pending, false);
    state = { receipt: state.receipt, pending, absent: false };
  }
  const effective = await effectiveRequest(c, files, state);
  const ceilings = {
    pool: { ...effective.installationValues.pool },
    perRun: { ...effective.installationValues.perRunCeilings },
    supportedProfiles: effective.installationValues.supportedProfiles,
  };
  const next = planFor(effective, expected, input.increase, c.context).request.installationValues.perRunCeilings;
  applyCold(db, { expected, operationId: input.operationId, ceilings }, input.increase, { effective, next });
  check(c.context);
  return { state, pending };
}
type Pool = { cpuMillis: number; memoryBytes: number };
/** `--share auto` sets the shared pool to the machine share, also over a pool the owner had lowered. */
function replacedNotice(before: Pool, installed: Pool): string | undefined {
  if (before.cpuMillis >= installed.cpuMillis && before.memoryBytes >= installed.memoryBytes) return undefined;
  return (
    `The shared pool had been lowered to ${before.cpuMillis} millicores and ${before.memoryBytes} bytes. ` +
    'The machine share replaces it; lower it again in Settings if you still want that.'
  );
}
/** Returns the shared pool the change replaced. */
async function commitCapacity(c: Captured, owners: Owners, state: State, input: CapacityChangeInput): Promise<Pool> {
  if (owners.postgres) {
    const done = await applyPlanned(c, owners, state, input, owners.postgres);
    await publishState(c, done.state, done.pending, true);
    return done.pending.expectedSettings.values.pool;
  }
  const io = owners.io;
  const custody = owners.source!.metadataCustody!;
  const database = io.acquireSync(
    () => nativeDatabase.open(custody),
    (db) => db.close(),
  );
  try {
    checkDestination(custody);
    database.value.exec(
      'PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA cache_size=-2048; PRAGMA mmap_size=0;',
    );
    const done = await applyPlanned(c, owners, state, input, database.value);
    await io.close(database);
    await publishState(c, done.state, done.pending, true);
    return done.pending.expectedSettings.values.pool;
  } finally {
    await io.close(database);
  }
}
/** The cold settings follow the planned change; a share is recomputed from the same totals and reserve. */
function applyCold(
  db: Parameters<typeof applyColdMemoryChange>[0],
  base: { expected: PendingCapacityChange['expectedSettings']; operationId: string; ceilings: ColdCeilings },
  increase: CapacityIncrease,
  plan: { effective: ProvisionRequest; next: ProvisionRequest['installationValues']['perRunCeilings'] },
): void {
  const { ceilings } = base;
  const { effective, next } = plan;
  if (increase.resource === 'runTime') {
    Object.assign(ceilings.perRun, { timeoutMs: next.timeoutMs, outputBytes: next.outputBytes });
    applyColdRunTimeChange(db, { ...base, next });
  } else if (increase.resource === 'share') {
    const share = machineShare(increase.daemon, effective.agentPolicy);
    requireInput(share !== null);
    Object.assign(ceilings.pool, share);
    Object.assign(ceilings.perRun, share);
    applyColdShareChange(db, { ...base, share });
  } else if (increase.resource === 'memory') {
    ceilings.perRun.memoryBytes = increase.bytes;
    applyColdMemoryChange(db, { ...base, memoryBytes: increase.bytes });
  } else {
    ceilings.pool.outputBytes = increase.bytes;
    applyColdOutputPoolChange(db, { ...base, outputBytes: increase.bytes });
  }
}
/** A repeated operation ID must ask for what it changed the first time. */
async function confirmCompleted(c: Captured, files: PrivateFiles, state: State, increase: CapacityIncrease) {
  const current = await effectiveRequest(c, files, state);
  const recorded = state.receipt.generation!.increase;
  if (recorded) requireInput(canonical(recorded) === canonical(increase));
  else requireInput(increase.resource === 'memory');
  if (increase.resource !== 'memory' && increase.resource !== 'outputPool') return;
  const { perRunCeilings, pool } = current.installationValues;
  const amount = increase.resource === 'memory' ? perRunCeilings.memoryBytes : pool.outputBytes;
  requireInput(amount === increase.bytes);
}
async function perform(c: Captured, owners: Owners, input: CapacityChangeInput): Promise<CapacityChangeResult> {
  const files = (owners.files = await filesFor(c));
  const state = await readState(c, files);
  refuseUnsupported(state);
  await verifyBaseline(c, files, state, input.operationId);
  check(c.context);
  if (state.receipt.generation) await validateCommittedGeneration(c, state.receipt.installationId, state.receipt);
  if (completed(state, input)) {
    await confirmCompleted(c, files, state, input.increase);
    return { installationId: state.receipt.installationId, operationId: input.operationId, status: 'unchanged' };
  }
  if (state.pending)
    requireInput(
      state.pending.operationId === input.operationId &&
        canonical(state.pending.increase) === canonical(input.increase),
    );
  const installed = (await effectiveRequest(c, files, state)).agentPolicy.pool;
  await openSource(c, owners, state);
  const replaced = await commitCapacity(c, owners, state, input);
  const notice = input.increase.resource === 'share' ? replacedNotice(replaced, installed) : undefined;
  return {
    installationId: state.receipt.installationId,
    operationId: input.operationId,
    status: 'changed',
    ...(notice ? { notice } : {}),
  };
}
/** Both leases, the cold proof and, for local metadata, custody of `metadata.sqlite` (plan P7: or the bound schema). */
async function openSource(c: Captured, owners: Owners, state: State): Promise<void> {
  if (state.receipt.stores?.metadata) owners.postgres = await openPostgres(c, state);
  const source = (owners.source = await openColdSource(owners.io, sourceLayout(c.request.root), {
    ...(owners.postgres ? { metadataReader: postgresReader(owners.postgres) } : {}),
    docker: c.context.docker,
    agentWorkerUrl: c.context.agentWorkerUrl,
    metadataWorkerUrl: c.context.backendWorkerUrl,
    baseline: true,
    receipt: state.receipt,
    expectedAgentConfigPath: join(c.request.root, 'config/agent.json'),
  }));
  requireInput(
    source.captured.installationId === state.receipt.installationId &&
      source.captured.journalAuthority === state.receipt.authority,
  );
}
function refuseUnsupported(state: State): void {
  // A pending offline upgrade owns the selector until it is activated or rolled back.
  if (state.receipt.upgradeFence) throw new ProvisionError('upgrade_blocked');
}
/** The bound database answers as the upgrade preflight requires; it is `io` here when it does not. */
async function openPostgres(c: Captured, state: State): Promise<PostgresConnection> {
  try {
    return await openBoundMetadata(c, state.receipt);
  } catch (error) {
    throw error instanceof UpgradeBlockedError ? new ProvisionError('io', { cause: error }) : error;
  }
}
async function drain(owners: Owners, failure: unknown): Promise<void> {
  const outcomes = await Promise.allSettled([owners.files?.close(), owners.io.closeAll(), owners.postgres?.closed()]);
  if (owners.cleanupUnknown || outcomes.some((outcome) => outcome.status === 'rejected')) {
    stranded.add(owners);
    throw new ProvisionError('cleanup', { cause: failure });
  }
  try {
    owners.source?.agentLease.close();
    owners.source?.backendLease.close();
  } catch (cause) {
    stranded.add(owners);
    throw new ProvisionError('cleanup', { cause });
  }
  active = false;
}
/** Explicit offline operation. Caller stops services and holds its packaging gate, if present. */
export async function changeInstalledCapacity(
  input: CapacityChangeInput,
  context: ProvisionContext,
): Promise<CapacityChangeResult> {
  if (active || stranded.size) throw new ProvisionError('conflict');
  requireInput(validatePrimitive('uuid', input.operationId).ok);
  input = { ...input, increase: captureCapacityIncrease(input.increase) };
  const c = capture(input.request, context);
  const owners: Owners = { io: new RecoveryIO(c.context), cleanupUnknown: false };
  active = true;
  let result: CapacityChangeResult | undefined;
  let failure: unknown;
  let failed = false;
  try {
    result = await perform(c, owners, input);
  } catch (error) {
    failure = error;
    failed = true;
    owners.cleanupUnknown =
      (error instanceof ProvisionError || error instanceof RecoveryError) && error.code === 'cleanup';
  }
  await drain(owners, failure);
  if (failed) throw failure;
  requireInput(result !== undefined);
  return result;
}

/** Existing memory entrypoint shares exactly the same offline ownership and recovery. */
export function changeInstalledMemory(
  input: MemoryChangeInput,
  context: ProvisionContext,
): Promise<CapacityChangeResult> {
  return changeInstalledCapacity(
    {
      request: input.request,
      operationId: input.operationId,
      increase: { resource: 'memory', bytes: input.memoryBytes },
    },
    context,
  );
}
