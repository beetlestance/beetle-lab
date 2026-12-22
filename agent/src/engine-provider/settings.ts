import { ENGINE_PROVIDERS } from './types.js';
import type { EngineProviderName, ProviderLimits, RunSize } from './types.js';

/** Installed provider settings; all optional, so an installation without them runs `docker` as before. */
export interface EngineProviderSettings {
  readonly provider: EngineProviderName;
  /** A hard bound on every engine start. Omitted adds no check beyond admission's ceilings. */
  readonly maxRunSize?: Partial<RunSize>;
  /** A hard bound on engines held at once. Omitted adds no check beyond admission's `maxConcurrent`. */
  readonly maxConcurrentEngines?: number;
  /** Port of the agent's private callback listener, reached on the engine network (decision 061). */
  readonly callbackPort?: number;
}
export const DEFAULT_CALLBACK_PORT = 4313;
export const DEFAULT_ENGINE_PROVIDER: EngineProviderSettings = Object.freeze({ provider: 'docker' });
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
function parsePort(raw: unknown): { callbackPort?: number } | undefined {
  if (raw === undefined) return {};
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 1024 && raw <= 65535
    ? { callbackPort: raw }
    : undefined;
}
function parseMaxSize(raw: unknown): { maxRunSize?: Partial<RunSize> } | undefined {
  if (raw === undefined) return {};
  const size = parseSize(raw);
  return size ? { maxRunSize: size } : undefined;
}
/** Strict parse of the installed `engineProvider` value; undefined means it is invalid. */
export function parseEngineProviderSettings(raw: unknown): EngineProviderSettings | undefined {
  if (raw === undefined) return DEFAULT_ENGINE_PROVIDER;
  const input = plain(raw, ['provider', 'maxRunSize', 'maxConcurrentEngines', 'callbackPort']);
  const provider = input && parseProvider(input.provider);
  const size = input && parseMaxSize(input.maxRunSize);
  const concurrency = input && parseConcurrency(input.maxConcurrentEngines);
  const port = input && parsePort(input.callbackPort);
  return provider && size && concurrency && port ? { provider, ...size, ...concurrency, ...port } : undefined;
}
/**
 * Unset bounds add no check: admission already holds new runs to the per-run ceilings and
 * `maxConcurrent`, and a run admitted before a ceiling was lowered must still start after a restart.
 * A set bound applies to every start.
 */
export function resolveLimits(settings: EngineProviderSettings): ProviderLimits {
  const size = settings.maxRunSize ?? {};
  return {
    maxRunSize: {
      cpuMillis: size.cpuMillis ?? Infinity,
      memoryBytes: size.memoryBytes ?? Infinity,
      pids: size.pids ?? Infinity,
    },
    maxConcurrentEngines: settings.maxConcurrentEngines ?? Infinity,
  };
}
