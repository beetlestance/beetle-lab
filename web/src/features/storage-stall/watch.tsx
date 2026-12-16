import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { ApiClientResult, InstallationStatus } from '@beetle/contracts/api';
import { ApiContext, useApi } from '../../app/api.js';
import { watchReplies } from '../../app/reply-watch.js';

/** While the banner shows, the installation status is read this often to see the stall clear. */
export const STALL_POLL_MS = 10_000;
/** Operations the backend refuses during a stall; a success proves admission reopened. */
const admissions = new Set(['createRun', 'createExport', 'createRunExport', 'createInput', 'applyWorkspaceRetention']);

/**
 * Whether this tab knows storage is stalled after one reply: a `storage_stalled` refusal or an
 * installation status naming the stall raises it; a status without it, or new work admitted,
 * clears it. Any other reply leaves it as it was.
 */
export function stallAfter(current: boolean, method: string, reply: ApiClientResult<unknown>): boolean {
  if (!reply.ok) return current || reply.error.protocol?.code === 'storage_stalled';
  if (method === 'getInstallationStatus') return (reply.value as InstallationStatus).storageStall === 'storage_stalled';
  return admissions.has(method) ? false : current;
}

/** Store operations refused with 503 `storage_unavailable` while an external artefact store is down. */
const storeAdmissions = new Set(['createRun', 'createExport', 'createRunExport', 'applyWorkspaceRetention']);
/**
 * What this tab knows about an external artefact store (decision 044): `unreachable` only from an
 * installation status that says so; `suspect` after a store operation was refused with
 * `storage_unavailable`, which has other causes too, so the status is read before any banner shows.
 */
export type StoreKnowledge = 'clear' | 'suspect' | 'unreachable';
export function storeAfter(current: StoreKnowledge, method: string, reply: ApiClientResult<unknown>): StoreKnowledge {
  if (!reply.ok) {
    const refused = storeAdmissions.has(method) && reply.error.protocol?.code === 'storage_unavailable';
    return refused && current === 'clear' ? 'suspect' : current;
  }
  if (method === 'getInstallationStatus')
    return (reply.value as InstallationStatus).storeStatus?.artefacts === 'unreachable' ? 'unreachable' : 'clear';
  return storeAdmissions.has(method) ? 'clear' : current;
}

/** Refused with 503 `capacity_unavailable` while the data root is low (decision 053); the reserve tier first. */
const lowClears = new Set(['createRun', 'retryRun', 'createExport', 'createRunExport', 'createInput']);
const lowRefusals = new Set([...lowClears, 'createSuite', 'createSuiteRevision', 'createFolder']);
/**
 * What this tab knows about low space on the data root: `low` only from an installation status
 * carrying `storageLow`; `suspect` after a refusal with `capacity_unavailable`, which has other
 * causes too. New work admitted from the reserve tier's list proves there is room again.
 */
export type LowKnowledge = 'clear' | 'suspect' | 'low';
export function lowAfter(current: LowKnowledge, method: string, reply: ApiClientResult<unknown>): LowKnowledge {
  if (!reply.ok) {
    const refused = lowRefusals.has(method) && reply.error.protocol?.code === 'capacity_unavailable';
    return refused && current === 'clear' ? 'suspect' : current;
  }
  if (method === 'getInstallationStatus') return (reply.value as InstallationStatus).storageLow ? 'low' : 'clear';
  return lowClears.has(method) ? 'clear' : current;
}

interface Knowledge {
  readonly stalled: boolean;
  readonly store: StoreKnowledge;
  readonly low: LowKnowledge;
}
const StallContext = createContext<Knowledge>({ stalled: false, store: 'clear', low: 'clear' });
export function useStorageStalled(): boolean {
  return useContext(StallContext).stalled;
}
/** True while the installation status reports the external artefact store unreachable. */
export function useArtefactStoreUnreachable(): boolean {
  return useContext(StallContext).store === 'unreachable';
}
/** True while the installation status reports low space on the data root. */
export function useStorageLow(): boolean {
  return useContext(StallContext).low === 'low';
}

/**
 * Watches every API reply for a storage stall (decision 042), an unreachable external artefact
 * store (decision 044) or low space on the data root (decision 053), wherever it was met. While either is known or suspected it reads the
 * installation status every 10 s through the watched client (a suspicion is checked at once), so
 * the banner leaves on its own once storage recovers. Replies pass through unchanged.
 */
export function StorageStallWatch({ children }: { children: ReactNode }) {
  const api = useApi();
  const [stalled, setStalled] = useState(false);
  const [store, setStore] = useState<StoreKnowledge>('clear');
  const [low, setLow] = useState<LowKnowledge>('clear');
  const watched = useMemo(
    () =>
      watchReplies(api, (name, reply) => {
        setStalled((current) => stallAfter(current, name, reply));
        setStore((current) => storeAfter(current, name, reply));
        setLow((current) => lowAfter(current, name, reply));
      }),
    [api],
  );
  const watching = stalled || store !== 'clear' || low !== 'clear';
  const suspect = store === 'suspect' || low === 'suspect';
  useEffect(() => {
    if (!watching) return;
    const controller = new AbortController();
    const read = () => void watched.getInstallationStatus({ signal: controller.signal });
    if (suspect) read();
    const timer = setInterval(read, STALL_POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [watching, suspect, watched]);
  const value = useMemo(() => ({ stalled, store, low }), [stalled, store, low]);
  return (
    <ApiContext.Provider value={watched}>
      <StallContext.Provider value={value}>{children}</StallContext.Provider>
    </ApiContext.Provider>
  );
}
