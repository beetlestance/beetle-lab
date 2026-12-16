import type { EventCustodyStore } from '../../../../ports/events.js';
import type { Operation, Value } from '../protocol.js';
type Send = (operation: Operation) => Promise<Value>;
type Reply<K extends keyof EventCustodyStore> = ReturnType<EventCustodyStore[K]>;

/** Metadata.events: each method is one worker operation; replies are captured by the RPC layer. */
export function eventCustodyClient(send: Send): EventCustodyStore {
  return {
    scan: (query) => send({ kind: 'eventScan', query }) as Reply<'scan'>,
    load: (binding) => send({ kind: 'eventLoad', binding }) as Reply<'load'>,
    ingest: (request) => send({ kind: 'eventIngest', request }) as Reply<'ingest'>,
    confirmAck: (request) => send({ kind: 'eventConfirmAck', request }) as Reply<'confirmAck'>,
    recordProblem: (request) => send({ kind: 'eventProblem', request }) as Reply<'recordProblem'>,
    close: (binding) => send({ kind: 'eventClose', binding }) as Reply<'close'>,
    confirmClosure: (request) => send({ kind: 'eventConfirmClosure', request }) as Reply<'confirmClosure'>,
  };
}
