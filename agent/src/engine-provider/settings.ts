import { parseEcsSettings } from './ecs-settings.js';
import type { EcsSettings } from './ecs-settings.js';
import { parseKubernetesSettings } from './kubernetes-settings.js';
import type { KubernetesSettings } from './kubernetes-settings.js';
import { parseTaskRunnerSettings } from './task-runner-settings.js';
import type { TaskRunnerSettings } from './task-runner-settings.js';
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
  /** The name or address engines outside the agent's own network reach it on; defaults to the agent container. */
  readonly callbackHost?: string;
  /**
   * Where engines read their input files when an S3 artefact store is configured: `store` (the engine
   * fetches them from the store) or `agent` (through the agent's callback). Default `store` for `ecs`, `agent` for `docker` and `kubernetes`.
   */
  readonly inputs?: 'agent' | 'store';
  /** Required by `ecs`, refused by `docker`. */
  readonly ecs?: EcsSettings;
  /** Required by `kubernetes`, refused by the others. */
  readonly kubernetes?: KubernetesSettings;
  /** Required by `task-runner`, refused by the others. */
  readonly taskRunner?: TaskRunnerSettings;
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
const hostName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u;
function parseHost(raw: unknown): { callbackHost?: string } | undefined {
  if (raw === undefined) return {};
  return typeof raw === 'string' && hostName.test(raw) ? { callbackHost: raw } : undefined;
}
function parseInputs(raw: unknown): { inputs?: 'agent' | 'store' } | undefined {
  if (raw === undefined) return {};
  return raw === 'agent' || raw === 'store' ? { inputs: raw } : undefined;
}
/** Whether engines read inputs from the artefact store when one is configured. */
export const readsInputsFromStore = (settings: EngineProviderSettings): boolean =>
  (settings.inputs ?? (settings.provider === 'ecs' ? 'store' : 'agent')) === 'store';
function parseEcs(provider: EngineProviderName | undefined, raw: unknown): { ecs?: EcsSettings } | undefined {
  if (provider === 'ecs') {
    const ecs = parseEcsSettings(raw);
    return ecs ? { ecs } : undefined;
  }
  return raw === undefined ? {} : undefined;
}
function parseKubernetes(
  provider: EngineProviderName | undefined,
  raw: unknown,
): { kubernetes?: KubernetesSettings } | undefined {
  if (provider === 'kubernetes') {
    const kubernetes = parseKubernetesSettings(raw);
    return kubernetes ? { kubernetes } : undefined;
  }
  return raw === undefined ? {} : undefined;
}
function parseTaskRunner(
  provider: EngineProviderName | undefined,
  raw: unknown,
): { taskRunner?: TaskRunnerSettings } | undefined {
  if (provider === 'task-runner') {
    const taskRunner = parseTaskRunnerSettings(raw);
    return taskRunner ? { taskRunner } : undefined;
  }
  return raw === undefined ? {} : undefined;
}
function parseMaxSize(raw: unknown): { maxRunSize?: Partial<RunSize> } | undefined {
  if (raw === undefined) return {};
  const size = parseSize(raw);
  return size ? { maxRunSize: size } : undefined;
}
/** Strict parse of the installed `engineProvider` value; undefined means it is invalid. */
export function parseEngineProviderSettings(raw: unknown): EngineProviderSettings | undefined {
  if (raw === undefined) return DEFAULT_ENGINE_PROVIDER;
  const input = plain(raw, [
    'provider',
    'maxRunSize',
    'maxConcurrentEngines',
    'callbackPort',
    'callbackHost',
    'inputs',
    'ecs',
    'kubernetes',
    'taskRunner',
  ]);
  if (!input) return undefined;
  const provider = parseProvider(input.provider);
  const parts = [
    parseMaxSize(input.maxRunSize),
    parseConcurrency(input.maxConcurrentEngines),
    parsePort(input.callbackPort),
    parseHost(input.callbackHost),
    parseInputs(input.inputs),
    parseEcs(provider, input.ecs),
    parseKubernetes(provider, input.kubernetes),
    parseTaskRunner(provider, input.taskRunner),
  ];
  if (!provider || parts.some((part) => part === undefined)) return undefined;
  return Object.assign({ provider }, ...parts) as EngineProviderSettings;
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
