import type { OutputGuard } from '../guard/index.js';
import type { ObservationPublisher } from '../observation/index.js';
import type { SchedulerStatus } from '../scheduler/index.js';

/** Sensor readings of the current published frame; null when unmeasured, unknown or not published. */
export interface SensorStatus {
  readonly idle: boolean | null;
  readonly thermalCelsius: number | null;
}
/** The output guard's watches; the oldest scan age is null with nothing watched. */
export interface GuardStatus {
  readonly watched: number;
  readonly ready: boolean;
  readonly oldestScanAgeMs: number | null;
}
/** The published capacity frame: known while one is eligible, aged from its observation time. */
export interface ObservationStatus {
  readonly known: boolean;
  readonly ageMs: number | null;
}
export interface RuntimeStatus {
  readonly ready: boolean;
  readonly closed: boolean;
  readonly retainedActors: number;
  readonly scheduler: SchedulerStatus;
  readonly sensors: SensorStatus;
  readonly guard: GuardStatus;
  readonly observation: ObservationStatus;
}
export interface RuntimeStatusParts {
  readonly closed: boolean;
  readonly publisher: Pick<ObservationPublisher, 'status' | 'snapshot'> | undefined;
  readonly guard: Pick<OutputGuard, 'status'> | undefined;
  readonly retainedActors: number;
  readonly scheduler: SchedulerStatus;
  /** Wall clock the observation age is measured against. */
  readonly wallNow?: () => number;
}

/** Reads the current eligible frame only; it never renews or samples anything. */
export function sensorStatus(publisher: Pick<ObservationPublisher, 'snapshot'> | undefined): SensorStatus {
  const observation = publisher?.snapshot()?.observation;
  const known = observation?.status === 'known';
  return {
    idle: known ? (observation.idle?.value ?? null) : null,
    thermalCelsius: known ? (observation.thermal?.celsius ?? null) : null,
  };
}
function observationStatus(publisher: RuntimeStatusParts['publisher'], wallNow: () => number): ObservationStatus {
  const observation = publisher?.snapshot()?.observation;
  if (observation?.status !== 'known') return { known: false, ageMs: null };
  return { known: true, ageMs: Math.max(0, wallNow() - observation.observedAt) };
}
function guardStatus(guard: RuntimeStatusParts['guard']): GuardStatus {
  if (!guard) return { watched: 0, ready: false, oldestScanAgeMs: null };
  const { watched, ready, oldestScanAgeMs } = guard.status();
  return { watched, ready, oldestScanAgeMs };
}

/** In-memory runtime status for `/healthz` diagnostics and metrics export; pure over its parts. */
export function runtimeStatus(parts: RuntimeStatusParts): RuntimeStatus {
  const { closed, scheduler, retainedActors } = parts;
  const publisher = closed ? undefined : parts.publisher;
  return {
    ready: !closed && parts.publisher?.status().ready === true,
    closed,
    retainedActors,
    scheduler,
    sensors: sensorStatus(publisher),
    guard: guardStatus(closed ? undefined : parts.guard),
    observation: observationStatus(publisher, parts.wallNow ?? Date.now),
  };
}
