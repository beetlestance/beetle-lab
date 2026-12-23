import { INPUT_PIECE_MS } from '@beetle/contracts/agent-link';
import type { ClientResult } from '@beetle/contracts';

const signalAborted = Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'aborted')!.get!;
const removeListener = EventTarget.prototype.removeEventListener;

export interface OriginalCall {
  readonly signal: AbortSignal;
  readonly done: Promise<void>;
  readonly offer: boolean;
  failure(): 'cancelled' | 'timeout' | undefined;
  abort(): void;
  finish(): void;
}

interface PendingCall extends OriginalCall {
  start(caller?: AbortSignal): void;
}

/** Construct internal custody without observing caller-owned registration hooks. */
function original(offer: boolean, timeoutMs = 5000): PendingCall {
  const controller = new AbortController();
  let cause: 'cancelled' | 'timeout' | undefined;
  let caller: AbortSignal | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let complete!: () => void;
  const done = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const stop = (reason: 'cancelled' | 'timeout') => {
    if (cause) return;
    cause = reason;
    controller.abort();
  };
  const abort = () => stop('cancelled');
  return {
    offer,
    signal: controller.signal,
    done,
    failure: () => cause,
    abort,
    start: (signal) => {
      // Brand-check without caller hooks before retaining a cleanup target.
      if (signal !== undefined) Reflect.apply(signalAborted, signal, []);
      caller = signal;
      timer = setTimeout(() => stop('timeout'), timeoutMs);
      caller?.addEventListener('abort', abort, { once: true });
      if (caller && Reflect.apply(signalAborted, caller, [])) abort();
    },
    finish: () => {
      clearTimeout(timer);
      try {
        if (caller) Reflect.apply(removeListener, caller, ['abort', abort]);
      } finally {
        complete();
      }
    },
  };
}

/** A stop hint cannot erase validated evidence already returned by original work. */
function settledResult<T>(result: ClientResult<T>, failure: 'cancelled' | 'timeout' | undefined): ClientResult<T> {
  if (result.ok || failure === undefined) return result;
  return { ok: false, error: { kind: failure } };
}

type CallKind = 'offer' | 'ordinary' | 'source' | 'bundle' | 'live' | 'history' | 'input';
/** Calls that move more than one reply's worth of bytes. */
const LONG_MS: Partial<Record<CallKind, number>> = { bundle: 30_000, history: 30_000, input: INPUT_PIECE_MS };

/** Credits belong to original work; abort is only a stop request. No wait queue. */
export class CallCredits {
  private readonly calls = new Set<OriginalCall>();
  private offers = 0;
  private ordinary = 0;
  private sources = 0;
  private live = 0;
  private history = 0;
  private closed = false;
  private closing: Promise<void> | undefined;

  private full(kind: CallKind): boolean {
    if (this.closed) return true;
    if (kind === 'offer') return this.offers >= 2;
    return this.ordinary >= 8 || this.subsetFull(kind);
  }

  private subsetFull(kind: Exclude<CallKind, 'offer'>): boolean {
    switch (kind) {
      case 'source':
      case 'bundle':
        return this.sources >= 2;
      case 'live':
        return this.live >= 2;
      case 'history':
        return this.history >= 1;
      default:
        return false;
    }
  }
  private count(kind: CallKind, delta: number): void {
    if (kind === 'offer') this.offers += delta;
    else this.ordinary += delta;
    if (kind === 'source' || kind === 'bundle') this.sources += delta;
    if (kind === 'live') this.live += delta;
    if (kind === 'history') this.history += delta;
  }

  async run<T>(
    kind: CallKind,
    caller: AbortSignal | undefined,
    work: (call: OriginalCall) => Promise<ClientResult<T>>,
  ): Promise<ClientResult<T>> {
    if (this.full(kind)) {
      return { ok: false, error: { kind: 'transport' } };
    }
    const call = original(kind === 'offer', LONG_MS[kind]);
    this.calls.add(call);
    this.count(kind, 1);
    try {
      call.start(caller);
      if (call.signal.aborted) return { ok: false, error: { kind: 'cancelled' } };
      const result = await work(call);
      return settledResult(result, call.failure());
    } catch {
      return { ok: false, error: { kind: call.failure() ?? 'transport' } };
    } finally {
      this.calls.delete(call);
      this.count(kind, -1);
      call.finish();
    }
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    const calls = [...this.calls];
    this.closing = Promise.all(calls.map((call) => call.done)).then(() => undefined);
    for (const call of calls) call.abort();
    return this.closing;
  }
}
