/**
 * The exporters' host-name lookup (decision 054: export never holds a service). Node resolves a
 * name with getaddrinfo on libuv's four-thread pool, which the service's own file work and its
 * calls by name (the backend's agent calls) share. On the Alpine images an absent collector name
 * takes 5 s to fail (EAI_AGAIN), so metrics, traces and logs retrying it held three of the four
 * threads and slowed runs by 13-19 s (3.0.0 collector profile, stopped case). Every exporter of a
 * process therefore shares one lookup per name at a time, and a failed name is answered from
 * memory for 10 s, so export holds at most one thread at a time and only briefly.
 */
import dns from 'node:dns';
import type { LookupAddress, LookupOptions } from 'node:dns';

export type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address?: string | LookupAddress[],
  family?: number,
) => void;
/** The shape `net.connect` calls: it always passes an options object. */
export type Lookup = (hostname: string, options: LookupOptions, callback: LookupCallback) => void;
export const FAILURE_HOLD_MS = 10_000;

interface Failure {
  readonly error: NodeJS.ErrnoException;
  readonly until: number;
}
/** A fresh error per caller, with only the fields `net` reads; no shared object is mutated. */
function copy(error: NodeJS.ErrnoException): NodeJS.ErrnoException {
  const fresh: NodeJS.ErrnoException = new Error(error.message);
  if (error.code !== undefined) fresh.code = error.code;
  if (error.errno !== undefined) fresh.errno = error.errno;
  if (error.syscall !== undefined) fresh.syscall = error.syscall;
  return fresh;
}
function keyOf(hostname: string, options: LookupOptions): string {
  return JSON.stringify([hostname, options.family ?? 0, options.all === true, options.hints ?? 0]);
}

/** Single flight per name and options, and a held failure; successes are never cached. */
export function sharedLookup(
  resolve: Lookup = (hostname, options, callback) => dns.lookup(hostname, options, callback as never),
  holdMs = FAILURE_HOLD_MS,
  now: () => number = () => performance.now(),
): Lookup {
  const pending = new Map<string, LookupCallback[]>();
  const failures = new Map<string, Failure>();
  return (hostname, options, callback) => {
    const key = keyOf(hostname, options);
    const held = failures.get(key);
    if (held && now() < held.until) {
      process.nextTick(callback, copy(held.error));
      return;
    }
    failures.delete(key);
    const waiting = pending.get(key);
    if (waiting) {
      waiting.push(callback);
      return;
    }
    const callbacks = [callback];
    pending.set(key, callbacks);
    resolve(hostname, options, (error, address, family) => {
      pending.delete(key);
      if (error) failures.set(key, { error, until: now() + holdMs });
      for (const done of callbacks) {
        if (error) done(copy(error));
        else done(null, address, family);
      }
    });
  };
}

/** One per process: the threads it protects are the process's. */
const collectorLookup = sharedLookup();
/** Agent options for every OTLP exporter: the exporter default (keep-alive) plus the shared lookup. */
export function exporterAgentOptions(): { keepAlive: true; lookup: Lookup } {
  return { keepAlive: true, lookup: collectorLookup };
}
