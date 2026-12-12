import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { ApiFault } from '../adapters/inbound/http/api-errors.js';
import {
  emptyUpgradeControl,
  MAXIMUM_ACTIVATIONS,
  readUpgradeControl,
  writeUpgradeControl,
} from './upgrade-control.js';
import type { UpgradeControl } from './upgrade-control.js';
import { protectUpgrade } from './upgrade-fence.js';
import { readUpgradeHostRecord } from './upgrade-host-record.js';
import type { UpgradeHostRecord } from './upgrade-host-record.js';

export type UpgradePhase = 'open' | 'draining' | 'fenced' | 'activated';
export interface UpgradeGateOptions {
  /** The host fence from the configuration selector, fixed for the life of the process. */
  readonly fence?: string | undefined;
  /** The private data directory that holds the upgrade control; absent, drain and activation are refused. */
  readonly directory?: string | undefined;
  readonly now?: () => Date;
}

/**
 * Whether this backend takes new work. The host fence closes it until the operation is
 * activated, on the host or here; an app drain closes it until it is cancelled or the host
 * fence takes over. Changes are serialized and written before they take effect.
 */
export class UpgradeGate {
  private chain: Promise<unknown> = Promise.resolve();
  private constructor(
    private readonly fence: string | null,
    private readonly directory: string | null,
    private control: UpgradeControl,
    private readonly now: () => Date,
    private readonly record: UpgradeHostRecord | null,
  ) {}

  static async open(options: UpgradeGateOptions): Promise<UpgradeGate> {
    const directory = options.directory ?? null;
    const control = directory ? await readUpgradeControl(directory) : emptyUpgradeControl;
    // The host writes its record only while the services are stopped, so one read suffices.
    const record = directory ? await readUpgradeHostRecord(directory) : null;
    const gate = new UpgradeGate(options.fence ?? null, directory, control, options.now ?? (() => new Date()), record);
    // A backend started under the host fence means the host has taken over from the drain.
    if (gate.fence && control.drain) await gate.save({ ...control, drain: null });
    return gate;
  }
  phase(): UpgradePhase {
    if (this.fence)
      return this.control.activations.some((row) => row.operationId === this.fence) ? 'activated' : 'fenced';
    return this.control.drain ? 'draining' : 'open';
  }
  operationId(): string | null {
    return this.fence ?? this.control.drain?.operationId ?? null;
  }
  /** The host tool's record of the last operation, as read at startup. */
  host(): UpgradeHostRecord | null {
    return this.record;
  }
  closed(): boolean {
    const phase = this.phase();
    return phase === 'fenced' || phase === 'draining';
  }
  startDrain(): Promise<void> {
    return this.serial(async () => {
      if (this.phase() === 'draining') return;
      if (this.phase() !== 'open') throw new ApiFault('conflict');
      await this.save({ ...this.control, drain: { operationId: randomUUID(), startedAt: this.now().toISOString() } });
    });
  }
  cancelDrain(): Promise<void> {
    return this.serial(async () => {
      if (this.phase() === 'open') return;
      if (this.phase() !== 'draining') throw new ApiFault('conflict');
      await this.save({ ...this.control, drain: null });
    });
  }
  activate(operationId: string): Promise<void> {
    return this.serial(async () => {
      if (operationId !== this.fence) throw new ApiFault('conflict');
      if (this.phase() === 'activated') return;
      const kept = this.control.activations.slice(-(MAXIMUM_ACTIVATIONS - 1));
      await this.save({
        ...this.control,
        activations: [...kept, { operationId, activatedAt: this.now().toISOString() }],
      });
    });
  }
  private serial(change: () => Promise<void>): Promise<void> {
    const run = this.chain.then(change);
    this.chain = run.catch(() => undefined);
    return run;
  }
  private async save(next: UpgradeControl): Promise<void> {
    if (this.directory === null) throw new ApiFault('conflict');
    await writeUpgradeControl(this.directory, next);
    this.control = next;
  }
}

/** Opens the gate and refuses new work on `server` while it is closed. */
export async function guardUpgrade(
  server: FastifyInstance,
  options: { readonly upgradeFence?: string; readonly upgradeControl?: string },
): Promise<UpgradeGate> {
  const gate = await UpgradeGate.open({ fence: options.upgradeFence, directory: options.upgradeControl });
  protectUpgrade(
    server,
    () => gate.closed(),
    () => gate.phase() === 'draining',
  );
  return gate;
}
