import type { PoolConfiguration, RuntimeObservation } from '../admission/index.js';
import type { DockerTransport, Operation } from '../backends/docker/index.js';
import type { VerifiedRoot } from '../staging/index.js';
import type { HostCounterSource } from './host-usage.js';
import type { ThermalSource } from './sensors/index.js';

export interface ObserverOptions {
  readonly root: VerifiedRoot;
  readonly transport: DockerTransport;
  readonly configuration: Pick<PoolConfiguration, 'pool' | 'controlReserve' | 'headroom'>;
  readonly wallNow?: () => number;
  /** Kernel counters for host use; absent means host use is never measured. */
  readonly hostCounters?: HostCounterSource;
  /** Hottest thermal zone; read only beside matching host counters, absent means never measured. */
  readonly thermal?: ThermalSource;
}
export interface ResourceObserver {
  /** One original at a time. Operational failures return an explicitly unknown sample. */
  sample(operation: Operation): Promise<RuntimeObservation>;
  /** Aborts sampling and waits for its original; shared transport lifetime remains external. */
  close(): Promise<void>;
}
export class ObserverError extends Error {
  constructor(readonly reason: 'invalid_input' | 'busy' | 'closed') {
    super(`Resource observer ${reason}`);
  }
}
