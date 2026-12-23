import type { DeliveryRuntime, DeliveryRuntimeOptions, DeliveryRuntimeState } from '../../../../ports/delivery.js';
import { deliver } from './attempt.js';
import type { DeliveryOperations } from './attempt.js';
import { discovery } from './discovery.js';
import { eventDiscovery } from './event-discovery.js';
import { collectEvents } from '../events/index.js';
import { Backoff, logRefusal } from '../../../../application/backoff/index.js';
import { storeFailed } from '../../../../ports/store-failure.js';

/**
 * A metadata `queue_full` refusal changed nothing: nothing was read, written or acknowledged, so
 * every remote effect already issued is one the reconcile, ACK or closure path repeats safely.
 */
class DeliveryBusy extends Error {}
function busyAware<A extends unknown[], R>(call: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return (...args) =>
    call(...args).catch((error: unknown) => {
      const code: unknown = error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
      throw code === 'queue_full' ? new DeliveryBusy() : error;
    });
}

function capture(options: DeliveryRuntimeOptions) {
  const interval = options.intervalMs ?? 250;
  if (!Number.isSafeInteger(interval) || interval < 25 || interval > 60_000)
    throw new Error('Invalid delivery interval');
  const store = options.store;
  const runs = options.runs;
  const gateway = options.gateway;
  const events = options.events;
  return {
    interval,
    onFailure: options.onFailure.bind(options),
    store: {
      scan: busyAware(store.scan.bind(store)),
      readOffer: busyAware(store.readOffer.bind(store)),
      claim: busyAware(store.claim.bind(store)),
      observe: busyAware(store.observe.bind(store)),
    },
    events: {
      scan: busyAware(events.scan.bind(events)),
      load: busyAware(events.load.bind(events)),
      ingest: busyAware(events.ingest.bind(events)),
      confirmAck: busyAware(events.confirmAck.bind(events)),
      recordProblem: busyAware(events.recordProblem.bind(events)),
      close: busyAware(events.close.bind(events)),
      confirmClosure: busyAware(events.confirmClosure.bind(events)),
    },
    runs: { getRun: busyAware(runs.getRun.bind(runs)) },
    attempt: gateway.attempt.bind(gateway),
  };
}

/** Attempts in hand at once; each agent has one of them at most (decision 078). */
const IN_HAND = 8;
interface Work {
  readonly subject: string;
  readonly attemptId: string;
  run(): Promise<void>;
}

/**
 * The next attempt to work on, taken in turn from event collection and the two dispatch lanes.
 * An agent's bad reply or evidence holds back that attempt only; the store failing stops the loop.
 */
function source(captured: ReturnType<typeof capture>, operations: DeliveryOperations, held: Held) {
  const next = discovery(captured.store.scan);
  const nextEvent = eventDiscovery(captured.events.scan);
  let lane = 0;
  return async (): Promise<Work | undefined> => {
    const eventTurn = lane === 2;
    lane = (lane + 1) % 3;
    if (eventTurn) {
      const candidate = await nextEvent(
        (binding) => held.lanes.has(binding.journalAuthority) || held.skips('events', binding.key.attempt.attemptId),
      );
      if (!candidate) return;
      const { binding } = candidate;
      return {
        subject: 'events',
        attemptId: binding.key.attempt.attemptId,
        run: async () => {
          const leave = operations.enter(binding.journalAuthority);
          if (!leave) return;
          const events = { store: captured.events, attempt: captured.attempt, signal: operations.signal };
          await collectEvents({ ...events, stopped: () => operations.stopped() }, binding).finally(leave);
        },
      };
    }
    const candidate = await next((key) => held.skips('delivery', key.attempt.attemptId));
    if (!candidate) return;
    const { key } = candidate;
    return { subject: 'delivery', attemptId: key.attempt.attemptId, run: () => deliver(operations, key) };
  };
}
/** What the loop has in hand and what it holds back. */
class Held {
  readonly lanes = new Set<string>();
  readonly working = new Map<string, Promise<void>>();
  readonly backoff = new Backoff();
  skips(subject: string, attemptId: string): boolean {
    return this.working.has(attemptId) || this.backoff.waiting(`${subject}:${attemptId}`);
  }
  enter(authority: string): (() => void) | null {
    if (this.lanes.has(authority)) return null;
    this.lanes.add(authority);
    return () => void this.lanes.delete(authority);
  }
}

/** Runs one item without holding up the loop; only the store failing reaches `fail`. */
function start(held: Held, work: Work, fail: (error: unknown) => Promise<void>): void {
  const item = `${work.subject}:${work.attemptId}`;
  const done = work
    .run()
    .then(() => held.backoff.succeeded(item))
    .catch(async (error: unknown) => {
      // A full metadata mailbox refused a call (see busyAware); a later turn retries it.
      if (error instanceof DeliveryBusy) return;
      if (storeFailed(error)) return void fail(error);
      logRefusal(work.subject, { attemptId: work.attemptId }, error, held.backoff.failed(item));
    })
    .finally(() => held.working.delete(work.attemptId));
  held.working.set(work.attemptId, done);
}

/** One bounded loop; close retains every original and never closes the gateway. */
export function startDeliveryRuntime(options: DeliveryRuntimeOptions): DeliveryRuntime {
  const captured = capture(options);
  const controller = new AbortController();
  const held = new Held();
  let stopped = false;
  let status: DeliveryRuntimeState['status'] = 'running';
  let reason: DeliveryRuntimeState['reason'] = null;
  let failure: unknown;
  let failing: Promise<void> | undefined;
  let active: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const operations: DeliveryOperations = {
    ...captured,
    signal: controller.signal,
    stopped: () => stopped,
    enter: (authority) => held.enter(authority),
  };
  const take = source(captured, operations, held);
  function stop(): void {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    controller.abort();
  }
  async function fail(error: unknown): Promise<void> {
    status = 'failed';
    reason = 'operation_failure';
    failure = error;
    stop();
    try {
      await captured.onFailure(error);
    } catch (notification: unknown) {
      reason = 'failure_notification';
      failure = new AggregateError([error, notification], 'Delivery failure notification failed');
    }
  }
  async function turn(): Promise<void> {
    try {
      if (held.working.size < IN_HAND) {
        const work = await take();
        if (!stopped && work) start(held, work, (error) => (failing ??= fail(error)));
      }
    } catch (error: unknown) {
      if (!(error instanceof DeliveryBusy)) await (failing ??= fail(error));
    } finally {
      active = undefined;
      if (!stopped) schedule(captured.interval);
    }
  }
  function schedule(delay: number): void {
    timer = setTimeout(() => {
      timer = undefined;
      active = Promise.resolve().then(turn);
    }, delay);
  }
  function close(): Promise<void> {
    if (closing) return closing;
    stop();
    closing = (async () => {
      await active;
      await Promise.allSettled([...held.working.values()]);
      await failing;
      if (status === 'failed') throw failure;
      status = 'closed';
    })();
    return closing;
  }
  schedule(0);
  return Object.freeze({
    state: () => Object.freeze({ status, active: active !== undefined || held.working.size > 0, reason }),
    close,
  });
}
