import type { DeliveryRuntime, DeliveryRuntimeOptions, DeliveryRuntimeState } from '../../../../ports/delivery.js';
import { deliver } from './attempt.js';
import type { DeliveryOperations } from './attempt.js';
import { discovery } from './discovery.js';
import { eventDiscovery } from './event-discovery.js';
import { collectEvents } from '../events/index.js';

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

/** One bounded loop; close retains every original and never closes the gateway. */
export function startDeliveryRuntime(options: DeliveryRuntimeOptions): DeliveryRuntime {
  const captured = capture(options);
  const controller = new AbortController();
  const next = discovery(captured.store.scan);
  const nextEvent = eventDiscovery(captured.events.scan);
  let lane = 0;
  let stopped = false;
  let status: DeliveryRuntimeState['status'] = 'running';
  let reason: DeliveryRuntimeState['reason'] = null;
  let failure: unknown;
  let active: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const operations: DeliveryOperations = { ...captured, signal: controller.signal, stopped: () => stopped };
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
      const eventTurn = lane === 2;
      lane = (lane + 1) % 3;
      if (eventTurn) {
        const candidate = await nextEvent();
        if (!stopped && candidate)
          await collectEvents(
            { store: captured.events, attempt: captured.attempt, signal: controller.signal, stopped: () => stopped },
            candidate.binding,
          );
      } else {
        const candidate = await next();
        if (!stopped && candidate) await deliver(operations, candidate.key);
      }
    } catch (error: unknown) {
      // A full metadata mailbox refused a call (see busyAware); the next turn retries it.
      if (!(error instanceof DeliveryBusy)) await fail(error);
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
      if (status === 'failed') throw failure;
      status = 'closed';
    })();
    return closing;
  }
  schedule(0);
  return Object.freeze({ state: () => Object.freeze({ status, active: active !== undefined, reason }), close });
}
