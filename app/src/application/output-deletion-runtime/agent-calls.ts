import type { ClientResult } from '@beetle/contracts';
import { Backoff, logRefusal } from '../backoff/index.js';
import { storeFailed } from '../../ports/store-failure.js';

/** The deletion lanes share one serial loop, so a call that took this long is made to wait its turn. */
const SLOW_MS = 1000;
type Failed = Extract<ClientResult<unknown>, { ok: false }>;
export interface AgentCall<T, R> {
  readonly lane: string;
  /** The agent's journal authority, and the one item the call is about. */
  readonly agent: string;
  readonly item: string;
  call(): Promise<ClientResult<T>>;
  /** An unreachable or busy agent, which holds back all of its items. */
  retryable(result: Failed): boolean;
  accept(value: T): R;
}

/**
 * Decision 078: the retirement, settlement and copy release lanes' calls to agents. Nothing an
 * agent answers stops the lanes: it holds back that item, or that agent, and the others go first.
 */
export class AgentCalls {
  private readonly backoff = new Backoff();
  waiting(key: string): boolean {
    return this.backoff.waiting(key);
  }
  /** The accepted reply, or undefined when the item or its agent is to wait. */
  async ask<T, R>(request: AgentCall<T, R>): Promise<R | undefined> {
    const { agent, item } = request;
    if (this.backoff.waiting(agent) || this.backoff.waiting(item)) return undefined;
    const started = performance.now();
    const result = await request.call();
    const took = performance.now() - started;
    if (!result.ok) {
      if (request.retryable(result)) this.backoff.failed(agent);
      else this.refused(request.lane, item, Error('Agent refused'));
      return undefined;
    }
    if (took > SLOW_MS) this.backoff.hold(agent, took * 4);
    else this.backoff.succeeded(agent);
    try {
      return request.accept(result.value);
    } catch (error) {
      this.refused(request.lane, item, error);
      return undefined;
    }
  }
  /** The store's refusal of what an agent reported; a failed store still stops the backend. */
  refused(lane: string, item: string, error: unknown): void {
    if (storeFailed(error)) throw error;
    logRefusal(lane, { item }, error, this.backoff.failed(item));
  }
  succeeded(item: string): void {
    this.backoff.succeeded(item);
  }
  /** Waits for this item without counting a failure, as for a release the agent has not finished. */
  hold(item: string): void {
    this.backoff.hold(item, 1000);
  }
}
