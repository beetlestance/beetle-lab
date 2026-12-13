import { readS3InstallationMarker } from '../adapters/outbound/object-store/index.js';
import type { MarkerState, S3Seam, S3StoreConfig } from '../adapters/outbound/object-store/index.js';
import { OutputByteError } from '../ports/output-bytes.js';
import { StoreBindingError, s3StoreConfig } from './store-binding.js';
import type { ArtefactStoreBinding } from './store-binding.js';
import type { ExternalOutputStore } from './output-runtime/index.js';

/** Decision 044: whether the bound artefact store answered its last probe or job. */
export type ArtefactStoreState = 'reachable' | 'unreachable';
export interface ObjectStoreTiming {
  /** Bound of one probe, including its retries. */
  readonly probeTimeoutMs: number;
  /** Probe period while the store answers, and while it does not. */
  readonly reachableMs: number;
  readonly unreachableMs: number;
}
const TIMING: ObjectStoreTiming = Object.freeze({ probeTimeoutMs: 5000, reachableMs: 30_000, unreachableMs: 5000 });

/** Probe outcome: the marker's state, or `unreachable` for any failure to get an answer. */
type ProbeResult = MarkerState | 'unreachable';
/** `binding_changed` with the fixed marker hint (`startupFailureMessage`). */
function markerRefusal(): StoreBindingError {
  return new StoreBindingError('marker');
}

/**
 * Health of the bound S3 store: a periodic marker probe plus the outcomes of artefact jobs.
 * While unreachable, `/healthz` reports the stall `object_store_unreachable` and new work is
 * refused; nothing exits for it. A store that answers without this installation's marker is
 * reported once through `onLost` (fatal, as `binding_changed`), and probing stops.
 */
export class ObjectStoreHealth {
  private current: ArtefactStoreState = 'reachable';
  private checkedAtMs: number | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private probing: Promise<void> | undefined;
  private stopped = false;
  constructor(
    private readonly probe: () => Promise<ProbeResult>,
    private readonly onLost: (error: unknown) => void,
    private readonly timing: ObjectStoreTiming = TIMING,
  ) {}
  state(): ArtefactStoreState {
    return this.current;
  }
  status(): { readonly artefacts: ArtefactStoreState; readonly checkedAtMs: number | null } {
    return Object.freeze({ artefacts: this.current, checkedAtMs: this.checkedAtMs });
  }
  stall(): 'object_store_unreachable' | null {
    return this.current === 'unreachable' ? 'object_store_unreachable' : null;
  }
  /** A remote job's outcome: `unavailable` marks the store unreachable and probes soon; success marks it reachable. */
  observe(error?: unknown): void {
    if (this.stopped) return;
    if (error === undefined) return this.record('reachable');
    if (!(error instanceof OutputByteError && error.code === 'unavailable')) return;
    const changed = this.current === 'reachable';
    this.record('unreachable');
    if (changed) this.schedule(0);
  }
  /** The first probe, awaited at startup: a missing or foreign marker refuses to start. */
  async start(): Promise<void> {
    const result = await this.probe();
    if (result === 'absent' || result === 'mismatch') throw markerRefusal();
    this.record(result === 'present' ? 'reachable' : 'unreachable');
    this.schedule(this.period());
  }
  close(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    return this.probing ?? Promise.resolve();
  }
  /** Fatal: probing stops, the stall stays visible, and the owner exits under decision 041. */
  private lost(error: unknown): void {
    this.record('unreachable');
    this.stopped = true;
    this.onLost(error);
  }
  private record(state: ArtefactStoreState): void {
    this.current = state;
    this.checkedAtMs = Date.now();
  }
  private period(): number {
    return this.current === 'reachable' ? this.timing.reachableMs : this.timing.unreachableMs;
  }
  private schedule(delayMs: number): void {
    if (this.stopped || this.probing) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.check(), delayMs);
    this.timer.unref();
  }
  private check(): void {
    this.timer = undefined;
    this.probing = this.probe()
      .then((result) => {
        if (this.stopped) return;
        if (result === 'absent' || result === 'mismatch') return this.lost(markerRefusal());
        this.record(result === 'present' ? 'reachable' : 'unreachable');
      })
      .catch((error: unknown) => this.lost(error))
      .finally(() => {
        this.probing = undefined;
        this.schedule(this.period());
      });
  }
}

/**
 * One bounded marker read. A failure to get an answer is `unreachable`, which the health
 * reports; settings the client refuses stay `invalid_input` and stop the start.
 */
export function markerProbe(config: S3StoreConfig, timeoutMs: number, seam?: S3Seam): () => Promise<ProbeResult> {
  return async () => {
    try {
      return await readS3InstallationMarker(config, { timeoutMs, ...(seam ? { seam } : {}) });
    } catch (error) {
      if (error instanceof OutputByteError && error.code === 'invalid_input') throw error;
      return 'unreachable';
    }
  };
}
export interface OpenedObjectStore {
  readonly health: ObjectStoreHealth;
  /** What the output runtime publishes to; it shares this health. */
  readonly output: ExternalOutputStore;
}
/**
 * Opens the health of the bound store and runs its first probe before the backend serves. An
 * unreachable store still starts (with the stall); a missing or foreign marker refuses.
 */
export async function openObjectStoreHealth(
  binding: ArtefactStoreBinding,
  onLost: (error: unknown) => void,
  options: { readonly seam?: S3Seam; readonly timing?: ObjectStoreTiming } = {},
): Promise<OpenedObjectStore> {
  const config = s3StoreConfig(binding);
  const timing = options.timing ?? TIMING;
  const health = new ObjectStoreHealth(markerProbe(config, timing.probeTimeoutMs, options.seam), onLost, timing);
  await health.start();
  const output = Object.freeze({
    kind: 's3' as const,
    config,
    health,
    ...(options.seam ? { seam: options.seam } : {}),
  });
  return Object.freeze({ health, output });
}
