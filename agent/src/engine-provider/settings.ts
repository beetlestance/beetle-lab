import { ENGINE_PROVIDERS } from './types.js';
import type { EngineProviderName, ProviderLimits, RunSize } from './types.js';

/** Installed provider settings; all optional, so an installation without them runs `docker` as before. */
export interface EngineProviderSettings {
  readonly provider: EngineProviderName;
  /** At most the per-run ceilings. Omitted means those ceilings. */
  readonly maxRunSize?: Partial<RunSize>;
  /** At most `maxConcurrent` (decision 063). Omitted means `maxConcurrent`. */
  readonly maxConcurrentEngines?: number;
}
export const DEFAULT_ENGINE_PROVIDER: EngineProviderSettings = Object.freeze({ provider: 'docker' });
/** The existing admission ceilings the defaults come from. */
export interface InstalledCeilings {
  readonly perRun: RunSize;
  readonly maxConcurrent: number;
}
const sizeKeys = ['cpuMillis', 'memoryBytes', 'pids'] as const;

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function plain(value: unknown, allowed: readonly string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return Object.keys(value).every((key) => allowed.includes(key)) ? (value as Record<string, unknown>) : undefined;
}
function parseSize(raw: unknown): Partial<RunSize> | undefined {
  const input = plain(raw, sizeKeys);
  if (!input) return undefined;
  const size: Partial<Record<(typeof sizeKeys)[number], number>> = {};
  for (const key of sizeKeys) {
    if (input[key] === undefined) continue;
    if (!positive(input[key])) return undefined;
    size[key] = input[key];
  }
  return size;
}
function parseProvider(raw: unknown): EngineProviderName | undefined {
  const provider = raw ?? 'docker';
  return ENGINE_PROVIDERS.includes(provider as EngineProviderName) ? (provider as EngineProviderName) : undefined;
}
function parseConcurrency(raw: unknown): { maxConcurrentEngines?: number } | undefined {
  if (raw === undefined) return {};
  return positive(raw) ? { maxConcurrentEngines: raw } : undefined;
}
function parseMaxSize(raw: unknown): { maxRunSize?: Partial<RunSize> } | undefined {
  if (raw === undefined) return {};
  const size = parseSize(raw);
  return size ? { maxRunSize: size } : undefined;
}
/** Strict parse of the installed `engineProvider` value; undefined means it is invalid. */
export function parseEngineProviderSettings(raw: unknown): EngineProviderSettings | undefined {
  if (raw === undefined) return DEFAULT_ENGINE_PROVIDER;
  const input = plain(raw, ['provider', 'maxRunSize', 'maxConcurrentEngines']);
  const provider = input && parseProvider(input.provider);
  const size = input && parseMaxSize(input.maxRunSize);
  const concurrency = input && parseConcurrency(input.maxConcurrentEngines);
  return provider && size && concurrency ? { provider, ...size, ...concurrency } : undefined;
}
/** A setting can only lower the existing ceilings, so the default changes nothing. */
export function resolveLimits(settings: EngineProviderSettings, ceilings: InstalledCeilings): ProviderLimits {
  const size = settings.maxRunSize ?? {};
  return {
    maxRunSize: {
      cpuMillis: Math.min(size.cpuMillis ?? Infinity, ceilings.perRun.cpuMillis),
      memoryBytes: Math.min(size.memoryBytes ?? Infinity, ceilings.perRun.memoryBytes),
      pids: Math.min(size.pids ?? Infinity, ceilings.perRun.pids),
    },
    maxConcurrentEngines: Math.min(settings.maxConcurrentEngines ?? Infinity, ceilings.maxConcurrent),
  };
}
