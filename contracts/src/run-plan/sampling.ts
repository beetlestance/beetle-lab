import { planLoad } from './load.js';

/** A target report holds 256 samples; a few are left for the readings before and after the load. */
const SAMPLES = 250;
type Sampled = { targetSampling?: { intervalMs: number; cooldownMs?: number } };

/**
 * The interval a run samples its target at: the configured one, or a wider one of whole seconds when the plan
 * would otherwise fill the report before it ends. The engine and the agent both take it from the configuration.
 */
export function samplingIntervalMs(config: Record<string, unknown>): number | null {
  const sampling = (config as Sampled).targetSampling;
  if (!sampling) return null;
  const covered = planLoad(config).durationMs + (sampling.cooldownMs ?? 0);
  if (covered / sampling.intervalMs <= SAMPLES) return sampling.intervalMs;
  return Math.min(60_000, Math.ceil(covered / SAMPLES / 1000) * 1000);
}
