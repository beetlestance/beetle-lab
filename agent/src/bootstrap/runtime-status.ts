import type { ObservationPublisher } from '../observation/index.js';
import type { SchedulerStatus } from '../scheduler/index.js';

/** Sensor readings of the current published frame; null when unmeasured, unknown or not published. */
export interface SensorStatus {
  readonly idle: boolean | null;
  readonly thermalCelsius: number | null;
}
export interface RuntimeStatus {
  readonly ready: boolean;
  readonly closed: boolean;
  readonly retainedActors: number;
  readonly scheduler: SchedulerStatus;
  readonly sensors: SensorStatus;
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

/** In-memory runtime status for `/healthz` diagnostics and metrics export; pure over its parts. */
export function runtimeStatus(
  closed: boolean,
  publisher: Pick<ObservationPublisher, 'status' | 'snapshot'> | undefined,
  retainedActors: number,
  scheduler: SchedulerStatus,
): RuntimeStatus {
  return {
    ready: !closed && publisher?.status().ready === true,
    closed,
    retainedActors,
    scheduler,
    sensors: sensorStatus(closed ? undefined : publisher),
  };
}
