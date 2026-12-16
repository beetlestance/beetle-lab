import { useEffect, useSyncExternalStore } from 'react';
import { focusManager } from '@tanstack/react-query';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { foldStreamEvent, openRunEventStream, streamDrives, streamFinal } from './stream.js';
import type { StreamStatus } from './stream.js';
import type { Timeline } from './projection.js';
import type { Owner } from './read.js';

/**
 * One stream per timeline query, shared by every view of the same Run attempt, so a run page
 * holds one of the backend's 8 streams however many panels read its events.
 */
interface Entry {
  mounted: number;
  wanted: number;
  status: StreamStatus;
  close?: () => void;
  listeners: Set<() => void>;
}
const idle: StreamStatus = Object.freeze({ phase: 'idle' });
const registry = new WeakMap<QueryClient, Map<string, Entry>>();
function entryFor(client: QueryClient, key: QueryKey): Entry {
  let entries = registry.get(client);
  if (!entries) registry.set(client, (entries = new Map()));
  const id = JSON.stringify(key);
  let entry = entries.get(id);
  if (!entry) entries.set(id, (entry = { mounted: 0, wanted: 0, status: idle, listeners: new Set() }));
  return entry;
}
function publish(entry: Entry, status: StreamStatus) {
  entry.status = status;
  for (const listener of entry.listeners) listener();
}
function open(input: { client: QueryClient; key: QueryKey; owner: Owner; entry: Entry }) {
  const { client, key, owner, entry } = input;
  const cursor = client.getQueryData<Timeline>(key)?.cursor;
  if (cursor === undefined) return;
  const refetch = () => void client.refetchQueries({ queryKey: key, exact: true }, { cancelRefetch: false });
  entry.close = openRunEventStream({
    owner,
    cursor,
    handlers: {
      event(event, id) {
        const previous = client.getQueryData<Timeline>(key);
        if (!previous) return;
        const next = foldStreamEvent(previous, owner, event, id);
        // A missed event (a read replaced the cache mid-stream) is read back from the cache cursor.
        if (next === 'gap') refetch();
        else if (next !== previous) client.setQueryData(key, next);
      },
      // `end` is the stream's view; one listRunEvents read stays authoritative.
      end: refetch,
      status(status) {
        // A poll still in flight would overwrite streamed rows when it lands.
        if (status.phase === 'live') void client.cancelQueries({ queryKey: key, exact: true });
        publish(entry, status);
      },
    },
  });
}
function release(entry: Entry) {
  entry.close?.();
  delete entry.close;
  if (!streamFinal(entry.status.phase)) publish(entry, idle);
}

/** The shared stream's status for one timeline query; `idle` when none is open. */
export function useStreamStatus(client: QueryClient, key: QueryKey): StreamStatus {
  const entry = entryFor(client, key);
  return useSyncExternalStore(
    (listener) => {
      entry.listeners.add(listener);
      return () => entry.listeners.delete(listener);
    },
    () => entry.status,
  );
}

/**
 * Follows the run event stream while `wanted` and the page is focused (as polling pauses), from
 * the cached timeline's cursor. Once the stream ends, is refused or fails, it stays closed for this
 * mount and reads fall back to `listRunEvents`.
 */
export function useEventStream(input: { client: QueryClient; key: QueryKey; owner: Owner; wanted: boolean }) {
  const { client, key, owner, wanted } = input;
  const entry = entryFor(client, key);
  const status = useStreamStatus(client, key);
  const focused = useSyncExternalStore(
    (listener) => focusManager.subscribe(listener),
    () => focusManager.isFocused(),
  );
  useEffect(() => {
    entry.mounted += 1;
    return () => {
      entry.mounted -= 1;
      if (entry.mounted === 0) registry.get(client)?.delete(JSON.stringify(key));
    };
  }, [entry]);
  const active = wanted && focused && !streamFinal(status.phase);
  useEffect(() => {
    if (!active) return;
    entry.wanted += 1;
    if (entry.wanted === 1) open({ client, key, owner, entry });
    return () => {
      entry.wanted -= 1;
      if (entry.wanted === 0) release(entry);
    };
  }, [active, entry, owner]);
  return { status, drives: streamDrives(status.phase) };
}
