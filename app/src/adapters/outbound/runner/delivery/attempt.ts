import { encodeCanonicalJson, encodeJson, validate } from '@beetle/contracts';
import type { AttemptSnapshot, ClientResult } from '@beetle/contracts';
import { getRun } from '../../../../application/runs/index.js';
import type { DispatchClaim, DispatchKey, DispatchStore } from '../../../../ports/dispatch.js';
import type { DeliveryRuntimeOptions } from '../../../../ports/delivery.js';
import type { RunnerAttemptClient } from '../../../../ports/runner.js';

export interface DeliveryOperations {
  store: DispatchStore;
  runs: DeliveryRuntimeOptions['runs'];
  attempt: DeliveryRuntimeOptions['gateway']['attempt'];
  signal: AbortSignal;
  stopped(): boolean;
  /** Takes the agent that holds this journal, or null while it is busy with another attempt. */
  enter(journalAuthority: string): (() => void) | null;
}
function sameKey(actual: DispatchKey, expected: DispatchKey): void {
  if (encodeCanonicalJson(actual, 1024) !== encodeCanonicalJson(expected, 1024))
    throw new Error('Invalid delivery identity');
}
function claimValue(input: DispatchClaim, expected: DispatchKey): DispatchClaim {
  const value = JSON.parse(encodeJson(input, 65_536)) as DispatchClaim;
  if (value.kind === 'blocked') return value;
  if (
    !['claimed', 'replay', 'acknowledged'].includes(value.kind) ||
    typeof value.journalAuthority !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value.journalAuthority)
  )
    throw new Error('Invalid delivery claim');
  if (value.kind !== 'acknowledged') sameKey(value.key, expected);
  return value;
}
function checked(result: ClientResult<AttemptSnapshot>): ClientResult<AttemptSnapshot> {
  if (!result.ok && result.error.kind === 'request') throw new Error('Invalid delivery request');
  return result;
}
function absent(result: ClientResult<AttemptSnapshot>, key: DispatchKey): boolean {
  if (result.ok || result.error.kind !== 'protocol' || result.error.status !== 404) return false;
  const error = validate('ProtocolError', result.error.protocol);
  if (!error.ok) return false;
  const value = error.value;
  return (
    value.reason === 'attempt_not_found' &&
    value.attemptId === key.attempt.attemptId &&
    value.organizationId === key.attempt.organizationId &&
    value.workspaceId === key.attempt.workspaceId
  );
}
async function currentRun(operations: DeliveryOperations, key: DispatchKey) {
  const run = await getRun(
    {
      id: key.runId,
      scope: { kind: 'workspace', organizationId: key.attempt.organizationId, workspaceId: key.attempt.workspaceId },
    },
    operations.runs,
  );
  if (run.activeAttemptId !== key.attempt.attemptId) throw new Error('Invalid delivery active attempt');
  return run;
}
function terminal(state: string): boolean {
  return ['finished', 'cancelled', 'errored'].includes(state);
}
function clientMethods(client: RunnerAttemptClient) {
  return {
    offer: client.offer.bind(client),
    snapshot: client.snapshot.bind(client),
    cancel: client.cancel.bind(client),
    cancelOriginal: client.cancelOriginal.bind(client),
    supplyInputs: client.supplyInputs?.bind(client),
    supplySecrets: client.supplySecrets?.bind(client),
  };
}
type Client = ReturnType<typeof clientMethods>;
type RunOffer = Parameters<Client['offer']>[0];
interface Receipt {
  operations: DeliveryOperations;
  key: DispatchKey;
  authority: string;
  client: Client;
}
async function observe(result: ClientResult<AttemptSnapshot>, receipt: Receipt): Promise<void> {
  checked(result);
  if (!result.ok) return;
  const { operations, key, authority } = receipt;
  // Positive originals remain in our custody even after synchronous close.
  const observed = await operations.store.observe({ key, journalAuthority: authority, snapshot: result.value });
  // A released (or rejected) attempt has nothing to cancel, and once its charge is released output
  // finalization and then deletion may commit before the Run read below. A still-charged attempt
  // stays in the reconcile lane, so its cancellation is never lost by stopping here.
  if (operations.stopped() || observed.executionCharged !== true) return;
  const run = await currentRun(operations, key);
  if (operations.stopped() || !(run.cancellationRequested || run.state === 'cancelled')) return;
  await cancelAttempt(receipt);
}
async function cancelAttempt({ operations, key, authority, client }: Receipt): Promise<void> {
  const attempt = key.attempt;
  const cancellation = checked(
    await client.cancel(
      {
        protocolVersion: '1.0',
        organizationId: attempt.organizationId,
        workspaceId: attempt.workspaceId,
        attemptId: attempt.attemptId,
        generation: 1,
      },
      operations.signal,
    ),
  );
  if (cancellation.ok)
    await operations.store.observe({ key, journalAuthority: authority, snapshot: cancellation.value });
}
/**
 * An agent that restarted before it began has the offer but no longer the secrets (decision 088). Asked after the
 * snapshot was observed, so a cancel has already been sent and nothing goes to a run that is being stopped.
 */
async function resupply(receipt: Receipt, offer: RunOffer): Promise<void> {
  const { operations, client, key } = receipt;
  if (!client.supplySecrets || (await nextAction(operations, key)) !== 'offer') return;
  // An offered attempt that can neither be given its secrets nor told they are gone would wait for ever.
  if ((await client.supplySecrets(offer, operations.signal)) === 'refused') await cancelAttempt(receipt);
}

async function reconcile(receipt: Receipt, acknowledged: boolean, offer: RunOffer): Promise<boolean> {
  const { operations, client, key } = receipt;
  const snapshot = checked(await client.snapshot(operations.signal));
  if (snapshot.ok) {
    await observe(snapshot, receipt);
    if (snapshot.value.state === 'offered' && !operations.stopped()) await resupply(receipt, offer);
    return false;
  }
  return !operations.stopped() && !acknowledged && absent(snapshot, key);
}
async function nextAction(
  operations: DeliveryOperations,
  key: DispatchKey,
): Promise<'offer' | 'cancelOriginal' | null> {
  if (operations.stopped()) return null;
  const run = await currentRun(operations, key);
  if (operations.stopped() || (terminal(run.state) && run.state !== 'cancelled')) return null;
  return run.cancellationRequested ? 'cancelOriginal' : 'offer';
}

/** Resolve permission under the stored claim; cancellation requires positive absence proof. */
async function authorizedAction(receipt: Receipt, kind: Exclude<DispatchClaim['kind'], 'blocked'>, offer: RunOffer) {
  if (kind !== 'claimed' && !(await reconcile(receipt, kind === 'acknowledged', offer))) return null;
  const action = await nextAction(receipt.operations, receipt.key);
  if (action !== 'cancelOriginal' || kind !== 'claimed') return action;
  // A fresh claim has not yet made the scoped read required for refusal evidence.
  if (!(await reconcile(receipt, false, offer))) return null;
  const current = await nextAction(receipt.operations, receipt.key);
  return current === 'cancelOriginal' ? current : null;
}

/** Storage alone owns claim/merge/release; this owner delivers one original. */
export async function deliver(operations: DeliveryOperations, key: DispatchKey): Promise<void> {
  const original = await operations.store.readOffer(key);
  if (operations.stopped()) return;
  sameKey(original.key, key);
  const claim = claimValue(await operations.store.claim(key), key);
  if (operations.stopped() || claim.kind === 'blocked') return;
  // A claim left undelivered is offered again from the reconcile lane, as after a restart.
  const leave = operations.enter(claim.journalAuthority);
  if (!leave) return;
  try {
    await deliverClaimed(operations, key, claim, original.offer);
  } finally {
    leave();
  }
}
/**
 * What goes ahead of an offer, to the agent that holds this claim and no other: a remote agent gets the run's files
 * (decision 078), then the secrets (decision 088). Left undelivered, the claim comes back here. An agent that will not
 * take secrets is offered the run all the same, and fails it at setup.
 */
async function supplied(receipt: Receipt, offer: RunOffer): Promise<boolean> {
  const { operations, client, key } = receipt;
  if (client.supplyInputs && offer.inputs.length > 0) {
    if ((await client.supplyInputs(offer, operations.signal)) !== 'ready' || operations.stopped()) return false;
  }
  if (!client.supplySecrets) return true;
  // Sending files takes a while; a run cancelled meanwhile gets no value.
  if ((await nextAction(operations, key)) !== 'offer') return false;
  return (await client.supplySecrets(offer, operations.signal)) !== 'later' && !operations.stopped();
}
async function deliverClaimed(
  operations: DeliveryOperations,
  key: DispatchKey,
  claim: Exclude<DispatchClaim, { kind: 'blocked' }>,
  offer: RunOffer,
): Promise<void> {
  const client = clientMethods(operations.attempt({ ...key.attempt, journalAuthority: claim.journalAuthority }));
  const receipt: Receipt = { operations, key, authority: claim.journalAuthority, client };
  const action = await authorizedAction(receipt, claim.kind, offer);
  if (!action || operations.stopped()) return;
  if (action === 'offer' && !(await supplied(receipt, offer))) return;
  await observe(checked(await client[action](offer, operations.signal)), receipt);
}
