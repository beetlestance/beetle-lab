import { useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ApiClientFailure, InstallationStatus, RuntimePoolReceipt } from '@beetle/contracts/api';
import { useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import type { PoolValues, RuntimePoolPolicy } from './runtime-pool.js';
import {
  cpuText,
  failureText,
  gibText,
  measuredLimit,
  parseCpus,
  parseGib,
  poolText,
  receiptText,
} from './runtime-pool.js';

type Outcome =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'receipt'; receipt: RuntimePoolReceipt }
  | { kind: 'failed'; failure: ApiClientFailure };

/** One request ID per intent: an unknown outcome replays the same ID; a decided one starts afresh. */
function useIntent() {
  const last = useRef<{ key: string; id: string } | null>(null);
  return {
    id(key: string): string {
      if (last.current?.key !== key) last.current = { key, id: crypto.randomUUID() };
      return last.current.id;
    },
    settle(): void {
      last.current = null;
    },
  };
}

function useRuntimePoolRequest(policy: RuntimePoolPolicy) {
  const api = useApi();
  const client = useQueryClient();
  const intent = useIntent();
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' });
  const send = async (pool: PoolValues) => {
    setOutcome({ kind: 'sending' });
    const requestId = intent.id(`${policy.version}:${pool.cpuMillis}:${pool.memoryBytes}`);
    const reply = await api
      .requestRuntimePool({
        body: { scope: { kind: 'installation' }, requestId, expectedVersion: policy.version, pool },
      })
      .catch(() => ({ ok: false as const, error: { kind: 'transport' as const } }));
    if (reply.ok || ('protocol' in reply.error && reply.error.protocol)) intent.settle();
    setOutcome(reply.ok ? { kind: 'receipt', receipt: reply.value.receipt } : { kind: 'failed', failure: reply.error });
    await client.invalidateQueries({ queryKey: queryKeys.installationStatus, exact: true });
  };
  return { outcome, send };
}

function Message({ outcome, policy }: { outcome: Outcome; policy: RuntimePoolPolicy }): ReactNode {
  if (outcome.kind === 'receipt') return <p role="status">{receiptText(outcome.receipt)}</p>;
  if (outcome.kind === 'failed') return <p role="alert">{failureText(outcome.failure)}</p>;
  if (policy.latest?.state === 'pending') return <p role="status">{receiptText(policy.latest)}</p>;
  return null;
}

/**
 * Settings / Installation / Capacity: the CPU and memory the agent may give runs, changed live up
 * to the measured daemon limit. Raising applies at once; lowering waits until nothing is running.
 */
export function RuntimePool({ status }: { status: InstallationStatus }): ReactNode {
  const policy = status.pool.policy;
  return policy ? <RuntimePoolForm policy={policy} limit={measuredLimit(status)} /> : null;
}

function RuntimePoolForm({ policy, limit }: { policy: RuntimePoolPolicy; limit: PoolValues | null }) {
  const [cpus, setCpus] = useState(() => cpuText(policy.adopted.cpuMillis));
  const [gib, setGib] = useState(() => gibText(policy.adopted.memoryBytes));
  const { outcome, send } = useRuntimePoolRequest(policy);
  const pool = { cpuMillis: parseCpus(cpus), memoryBytes: parseGib(gib) };
  const ready = pool.cpuMillis !== undefined && pool.memoryBytes !== undefined && limit !== null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) void send({ cpuMillis: pool.cpuMillis!, memoryBytes: pool.memoryBytes! });
  };
  return (
    <form className="runtime-pool" aria-label="Runtime pool" onSubmit={submit}>
      <h2 className="settings-subhead">Runtime pool</h2>
      <p className="setting-limit">
        The agent gives runs up to {poolText(policy.adopted)} (installed with {poolText(policy.installed)}).
        {limit ? ` This machine can give up to ${poolText(limit)}.` : ' The machine limit is not measured yet.'} The
        shared pool rows above can go up to the runtime pool.
      </p>
      <label>
        CPUs <input inputMode="decimal" value={cpus} onChange={(event) => setCpus(event.target.value)} />
      </label>
      <label>
        Memory (GiB) <input inputMode="decimal" value={gib} onChange={(event) => setGib(event.target.value)} />
      </label>
      <button type="submit" disabled={!ready || outcome.kind === 'sending'}>
        {outcome.kind === 'sending' ? 'Applying…' : 'Apply runtime pool'}
      </button>
      <Message outcome={outcome} policy={policy} />
    </form>
  );
}
