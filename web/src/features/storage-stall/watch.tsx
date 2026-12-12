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

const StallContext = createContext(false);
export function useStorageStalled(): boolean {
  return useContext(StallContext);
}

/**
 * Watches every API reply for a storage stall (decision 042), wherever it was met. While one is
 * known it reads the installation status every 10 s through the watched client, so the banner
 * leaves on its own once storage recovers. Replies pass through unchanged.
 */
export function StorageStallWatch({ children }: { children: ReactNode }) {
  const api = useApi();
  const [stalled, setStalled] = useState(false);
  const watched = useMemo(
    () => watchReplies(api, (name, reply) => setStalled((current) => stallAfter(current, name, reply))),
    [api],
  );
  useEffect(() => {
    if (!stalled) return;
    const controller = new AbortController();
    const timer = setInterval(() => void watched.getInstallationStatus({ signal: controller.signal }), STALL_POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [stalled, watched]);
  return (
    <ApiContext.Provider value={watched}>
      <StallContext.Provider value={stalled}>{children}</StallContext.Provider>
    </ApiContext.Provider>
  );
}
