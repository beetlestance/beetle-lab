import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { ApiClient, ApiClientResult, UpgradeStatus } from '@beetle/contracts/api';
import { ApiContext, useApi } from '../../app/api.js';
import type { Announcement } from './announced.js';
import { afterStatus, readAnnouncement, storeAnnouncement } from './announced.js';

/**
 * What this tab knows of an upgrade: `paused` once any request was refused for it;
 * `announcement` (kept across reloads, `announced.ts`) while a serving backend last
 * reported it draining, fenced or activated, or refused a request for it; its
 * `offlineSince` once Beetle stopped answering after that. Only a reply from a serving
 * backend clears `offlineSince`.
 */
export interface UpgradeWatchState {
  readonly paused: boolean;
  readonly announcement: Announcement | null;
}
export interface UpgradeConnection {
  readonly paused: boolean;
  readonly announced: boolean;
  readonly offlineSince: number | null;
}
const WatchContext = createContext<UpgradeConnection>({ paused: false, announced: false, offlineSince: null });
export function useUpgradePaused(): boolean {
  return useContext(WatchContext).paused;
}
/** Announced upgrade and, once Beetle stops answering during it, since when. */
export function useUpgradeConnection(): UpgradeConnection {
  return useContext(WatchContext);
}

/** The App mounts only after a session check answered, so a stored offline spell has ended. */
function initialState(): UpgradeWatchState {
  const stored = readAnnouncement();
  return { paused: false, announcement: stored && { ...stored, offlineSince: null } };
}

/** Operations whose reply is the upgrade status. */
const statusReplies = new Set(['getUpgradeStatus', 'startUpgradeDrain', 'cancelUpgradeDrain', 'activateUpgrade']);

/** No reply from Beetle: the connection failed, timed out, or a proxy in front answered for it. */
function unreachable(reply: ApiClientResult<unknown>): boolean {
  if (reply.ok) return false;
  const { kind, status, protocol } = reply.error;
  if (kind === 'transport' || kind === 'timeout') return true;
  return !protocol && status !== undefined && status >= 502 && status <= 504;
}

const refusedForUpgrade = (reply: ApiClientResult<unknown>) =>
  !reply.ok && reply.error.protocol?.code === 'upgrade_pending';

/** The announcement after a reply from a serving backend; that reply ends any offline spell. */
function announcementAfter(stored: Announcement | null, method: string, reply: ApiClientResult<unknown>) {
  if (reply.ok && statusReplies.has(method)) return afterStatus(stored, reply.value as UpgradeStatus);
  if (refusedForUpgrade(reply))
    return { operationId: stored?.operationId ?? null, phase: stored?.phase ?? null, offlineSince: null };
  return stored?.offlineSince != null ? { ...stored, offlineSince: null } : stored;
}

/** Beetle stopped answering: an announced upgrade is offline from now, unless it already was. */
function wentOffline(state: UpgradeWatchState, now: number): UpgradeWatchState {
  const stored = state.announcement;
  return stored && stored.offlineSince === null ? { ...state, announcement: { ...stored, offlineSince: now } } : state;
}

/** The next watch state after one reply; an unchanged state is returned as is. */
export function observe(state: UpgradeWatchState, method: string, reply: ApiClientResult<unknown>, now: number) {
  if (!reply.ok && reply.error.kind === 'cancelled') return state;
  if (unreachable(reply)) return wentOffline(state, now);
  const announcement = announcementAfter(state.announcement, method, reply);
  const paused = state.paused || refusedForUpgrade(reply);
  if (paused === state.paused && sameAnnouncement(announcement, state.announcement)) return state;
  return { paused, announcement };
}

function sameAnnouncement(a: Announcement | null, b: Announcement | null): boolean {
  if (!a || !b) return a === b;
  return a.operationId === b.operationId && a.phase === b.phase && a.offlineSince === b.offlineSince;
}

/**
 * Watches every API reply: the first `upgrade_pending` refusal lets the shell explain the
 * pause once, wherever the refused action was, and a backend that stops answering during an
 * announced upgrade is offline for it rather than lost. Replies pass through unchanged.
 */
export function UpgradeWatch({ children }: { children: ReactNode }) {
  const api = useApi();
  const [state, setState] = useState(initialState);
  // Kept for a reload of this tab while the backend is stopped (the session screen reads it).
  useEffect(() => storeAnnouncement(state.announcement), [state.announcement]);
  const connection = useMemo(
    () => ({
      paused: state.paused,
      announced: state.announcement !== null,
      offlineSince: state.announcement?.offlineSince ?? null,
    }),
    [state],
  );
  const watched = useMemo(() => {
    const watch =
      (name: string, method: (...args: unknown[]) => unknown) =>
      (...args: unknown[]) => {
        const result = method.apply(api, args);
        if (!(result instanceof Promise)) return result;
        return result.then((reply: unknown) => {
          if (reply && typeof reply === 'object' && 'ok' in reply)
            setState((current) => observe(current, name, reply as ApiClientResult<unknown>, Date.now()));
          return reply;
        });
      };
    // The client is frozen, so a Proxy may not substitute its methods; a copy with wrapped methods may.
    const entries = Object.entries(api).map(([key, value]) => [
      key,
      typeof value === 'function' ? watch(key, value as (...args: unknown[]) => unknown) : value,
    ]);
    return Object.freeze(Object.fromEntries(entries)) as ApiClient;
  }, [api]);
  return (
    <ApiContext.Provider value={watched}>
      <WatchContext.Provider value={connection}>{children}</WatchContext.Provider>
    </ApiContext.Provider>
  );
}
