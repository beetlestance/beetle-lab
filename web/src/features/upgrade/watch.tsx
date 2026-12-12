import { createContext, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { ApiClient, ApiClientResult, UpgradeStatus } from '@beetle/contracts/api';
import { ApiContext, useApi } from '../../app/api.js';

/**
 * What this tab knows of an upgrade: `paused` once any request was refused for it;
 * `announced` while the last upgrade status it read was draining or fenced (or a request
 * was refused for the upgrade); `offlineSince` when, after that announcement, Beetle stopped
 * answering. Only a reply from a serving backend clears `offlineSince`.
 */
export interface UpgradeWatchState {
  readonly paused: boolean;
  readonly announced: boolean;
  readonly offlineSince: number | null;
}
const initial: UpgradeWatchState = { paused: false, announced: false, offlineSince: null };
const WatchContext = createContext<UpgradeWatchState>(initial);
export function useUpgradePaused(): boolean {
  return useContext(WatchContext).paused;
}
/** Announced upgrade and, once Beetle stops answering during it, since when. */
export function useUpgradeConnection(): UpgradeWatchState {
  return useContext(WatchContext);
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

/** Whether this reply announces an upgrade (true), ends one (false) or says nothing of it (null). */
function announcement(method: string, reply: ApiClientResult<unknown>): boolean | null {
  if (!reply.ok) return reply.error.protocol?.code === 'upgrade_pending' ? true : null;
  if (!statusReplies.has(method)) return null;
  const phase = (reply.value as UpgradeStatus).phase;
  return phase === 'draining' || phase === 'fenced';
}

/** A reply from a serving backend: it ends any offline spell and may announce or end the upgrade. */
function answered(state: UpgradeWatchState, method: string, reply: ApiClientResult<unknown>): UpgradeWatchState {
  const announced = announcement(method, reply) ?? state.announced;
  const paused = state.paused || (!reply.ok && reply.error.protocol?.code === 'upgrade_pending');
  if (state.offlineSince === null && announced === state.announced && paused === state.paused) return state;
  return { paused, announced, offlineSince: null };
}

/** The next watch state after one reply; an unchanged state is returned as is. */
export function observe(state: UpgradeWatchState, method: string, reply: ApiClientResult<unknown>, now: number) {
  if (!reply.ok && reply.error.kind === 'cancelled') return state;
  if (!unreachable(reply)) return answered(state, method, reply);
  return state.announced && state.offlineSince === null ? { ...state, offlineSince: now } : state;
}

/**
 * Watches every API reply: the first `upgrade_pending` refusal lets the shell explain the
 * pause once, wherever the refused action was, and a backend that stops answering during an
 * announced upgrade is offline for it rather than lost. Replies pass through unchanged.
 */
export function UpgradeWatch({ children }: { children: ReactNode }) {
  const api = useApi();
  const [state, setState] = useState(initial);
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
      <WatchContext.Provider value={state}>{children}</WatchContext.Provider>
    </ApiContext.Provider>
  );
}
