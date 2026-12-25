/**
 * A remote agent's polling connection. A new connection costs that agent a TLS handshake and a signed hello
 * (decision 078), so the reads the backend repeats all the time share one, one call at a time. A call that finds it
 * in use takes its own connection as every other call does: nothing waits here.
 */
import { Agent } from 'node:http';

/** Replaced after four to six minutes, so that agents polled together do not all reconnect together. */
const LIFE_MS = 300_000;

export interface Lease {
  readonly agent: Agent;
  /** `failed` drops the connection: what is left on it must never reach the next call. */
  release(failed: boolean): void;
}

export class KeptConnection {
  private current: { agent: Agent; until: number } | undefined;
  private busy = false;
  private closed = false;
  take(): Lease | undefined {
    if (this.busy || this.closed) return undefined;
    this.busy = true;
    if (this.current && performance.now() >= this.current.until) this.drop();
    this.current ??= {
      agent: new Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 }),
      until: performance.now() + LIFE_MS * (0.8 + 0.4 * Math.random()),
    };
    return {
      agent: this.current.agent,
      release: (failed) => {
        this.busy = false;
        if (failed) this.drop();
      },
    };
  }
  private drop(): void {
    this.current?.agent.destroy();
    this.current = undefined;
  }
  close(): void {
    this.closed = true;
    this.drop();
  }
}
