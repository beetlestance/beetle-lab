import { useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { InstallationStatus } from '@beetle/contracts/api';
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
  savedText,
} from './runtime-pool.js';
import { applyPool } from './apply-pool.js';
import type { Outcome } from './apply-pool.js';
import { poolNotice, smallestText } from './lowering.js';
import type { Installation } from './patch.js';

/** One request ID per intent: an unknown outcome replays the same ID; a decided one starts afresh. */
function useIntent() {
  const last = useRef(new Map<string, string>());
  return {
    id(key: string): string {
      let id = last.current.get(key);
      if (!id) last.current.set(key, (id = crypto.randomUUID()));
      return id;
    },
    settle(): void {
      last.current.clear();
    },
  };
}

function usePoolChange(data: Installation, policy: RuntimePoolPolicy) {
  const api = useApi();
  const client = useQueryClient();
  const intent = useIntent();
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' });
  const send = async (pool: PoolValues) => {
    setOutcome({ kind: 'sending' });
    const requestId = (step: string) => intent.id(`${step}:${pool.cpuMillis}:${pool.memoryBytes}`);
    const next = await applyPool({ api, data, policy, pool, requestId });
    if (next.kind !== 'failed' || ('protocol' in next.failure && next.failure.protocol)) intent.settle();
    setOutcome(next);
    await Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.settings }),
      client.invalidateQueries({ queryKey: queryKeys.installationStatus, exact: true }),
    ]);
  };
  return { outcome, send };
}

function Message({ outcome, policy }: { outcome: Outcome; policy: RuntimePoolPolicy }): ReactNode {
  if (outcome.kind === 'applied') return <p role="status">Runs can now use up to {poolText(outcome.pool)} together.</p>;
  if (outcome.kind === 'receipt') return <p role="status">{receiptText(outcome.receipt)}</p>;
  if (outcome.kind === 'failed')
    return <p role="alert">{outcome.step === 'agent' ? failureText(outcome.failure) : savedText(outcome.failure)}</p>;
  if (policy.latest?.state === 'pending') return <p role="status">{receiptText(policy.latest)}</p>;
  return null;
}

/**
 * Settings / Installation / Capacity: the CPU and memory runs may use together, changed live in
 * one action up to the measured daemon limit. Running runs are never stopped.
 */
export function RuntimePool({ data, status }: { data: Installation; status: InstallationStatus }): ReactNode {
  const policy = status.pool.policy;
  return policy ? <RuntimePoolForm data={data} status={status} policy={policy} /> : null;
}

interface FormProps {
  data: Installation;
  status: InstallationStatus;
  policy: RuntimePoolPolicy;
}

function RuntimePoolForm({ data, status, policy }: FormProps) {
  const limit = measuredLimit(status);
  const saved = data.values.pool;
  const [cpus, setCpus] = useState(() => cpuText(saved.cpuMillis));
  const [gib, setGib] = useState(() => gibText(saved.memoryBytes));
  const { outcome, send } = usePoolChange(data, policy);
  const pool = { cpuMillis: parseCpus(cpus), memoryBytes: parseGib(gib) };
  const ready = pool.cpuMillis !== undefined && pool.memoryBytes !== undefined;
  const notice = poolNotice(pool, saved, status);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) void send({ cpuMillis: pool.cpuMillis!, memoryBytes: pool.memoryBytes! });
  };
  return (
    <form className="runtime-pool" aria-label="CPU and memory for runs" onSubmit={submit}>
      <h2 className="settings-subhead">CPU and memory for runs</h2>
      <p className="setting-limit">
        Runs together may use up to {poolText(saved)} (installed with {poolText(policy.installed)}).
        {limit ? ` This machine can give up to ${poolText(limit)}.` : ' The machine limit is not measured yet.'} Running
        runs finish; queued runs that reserved more than a lower value are cancelled.
        {policy.smallestRun ? ` The smallest run needs ${smallestText(policy.smallestRun)}.` : ''}
      </p>
      <label>
        CPUs <input inputMode="decimal" value={cpus} onChange={(event) => setCpus(event.target.value)} />
      </label>
      <label>
        Memory (GiB) <input inputMode="decimal" value={gib} onChange={(event) => setGib(event.target.value)} />
      </label>
      {notice && <p role="status">{notice}</p>}
      <button type="submit" disabled={!ready || outcome.kind === 'sending'}>
        {outcome.kind === 'sending' ? 'Applying…' : 'Apply CPU and memory'}
      </button>
      <Message outcome={outcome} policy={policy} />
    </form>
  );
}
