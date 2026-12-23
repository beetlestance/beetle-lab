import { createHash } from 'node:crypto';
import { encodeJson, RUNNER_MAXIMUM_CONFIG_BYTES, validatePrimitive } from '@beetle/contracts';
import type {
  AdmissionCommand,
  ApprovedProfile,
  LaunchSettlement,
  PoolConfiguration,
  Resources,
  RuntimeObservation,
  Scope,
  ValidationIdentity,
} from '../admission/index.js';
import {
  addResources,
  resourceNames,
  validResources,
  MAX_ENGINE_PROFILES,
  MAX_RESOURCE_VALUE,
} from '../admission/index.js';
import { canonical } from './input.js';
import { captureAdmissionOffer } from './admission-offer.js';
import { capacityPolicyInput } from './capacity-policy-input.js';

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error('invalid_input');
}
function integer(value: number, maximum = Number.MAX_SAFE_INTEGER): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}
function text(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= 128;
}
function digest(value: string): boolean {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}
function strings(value: string[]): boolean {
  return Array.isArray(value) && value.length <= 64 && value.every(text);
}
function resources(value: Resources): void {
  requireValid(value && validResources(value));
  requireValid(resourceNames.every((name) => integer(value[name], MAX_RESOURCE_VALUE)));
}
function scope(key: Scope): void {
  requireValid(
    key && [key.attemptId, key.organizationId, key.workspaceId].every((value) => validatePrimitive('uuid', value).ok),
  );
  requireValid(integer(key.generation) && key.generation > 0);
}
function identity(value: ValidationIdentity): void {
  requireValid(value && text(value.manifestId) && text(value.profileId));
  requireValid(
    digest(value.schemaDigest) &&
      digest(value.configDigest) &&
      integer(value.catalogVersion) &&
      value.catalogVersion > 0,
  );
}
function profile(value: ApprovedProfile): void {
  requireValid(value && text(value.manifestId) && text(value.profileId) && text(value.engineId));
  requireValid(
    typeof value.imageDigest === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(value.imageDigest) &&
      digest(value.schemaDigest),
  );
  requireValid(
    integer(value.configVersion) &&
      value.configVersion > 0 &&
      integer(value.catalogVersion) &&
      value.catalogVersion > 0,
  );
  profileMinimum(value);
  requireValid(strings(value.capabilities) && strings(value.controls));
  requireValid(['cpu', 'memory', 'pids', 'timeout', 'output'].every((control) => value.controls.includes(control)));
}
function profileMinimum(value: ApprovedProfile): void {
  resources(value.minimum);
  requireValid(integer(value.minimum.timeoutMs) && value.minimum.timeoutMs > 0);
}
function configuration(value: PoolConfiguration): void {
  requireValid(value);
  for (const budget of [value.pool, value.perRun, value.controlReserve, value.headroom]) resources(budget);
  addResources(value.controlReserve, value.headroom);
  requireValid(integer(value.maxConcurrent, 64) && value.maxConcurrent > 0);
  requireValid(integer(value.maxTimeoutMs) && value.maxTimeoutMs > 0);
  requireValid(integer(value.observationTtlMs, 300_000) && value.observationTtlMs > 0);
  requireValid(
    Array.isArray(value.profiles) && value.profiles.length > 0 && value.profiles.length <= MAX_ENGINE_PROFILES,
  );
  value.profiles.forEach(profile);
  requireValid(Array.isArray(value.requiredSensors) && value.requiredSensors.length <= 2);
  requireValid(value.requiredSensors.every((sensor) => sensor === 'idle' || sensor === 'thermal'));
  thermalConfiguration(value);
}
function thermalConfiguration(value: PoolConfiguration): void {
  if (!value.thermal) return;
  requireValid(
    Number.isFinite(value.thermal.maximumCelsius) &&
      value.thermal.maximumCelsius >= -100 &&
      value.thermal.maximumCelsius <= 300,
  );
  requireValid(text(value.thermal.source) && integer(value.thermal.configuredAt));
}
function observation(value: RuntimeObservation): void {
  requireValid(value && text(value.source) && integer(value.observedAt));
  requireValid(value.status === 'known' || value.status === 'unknown');
  resources(value.capacity);
  requireValid(integer(value.freeDiskBytes) && strings(value.controls));
  provenance(value);
  idleObservation(value);
  thermalObservation(value);
  guardObservation(value);
  hostUsageObservation(value);
  platformObservation(value);
}
function platformObservation(value: RuntimeObservation): void {
  if (value.platform === undefined) return;
  requireValid(value.status === 'known' && value.platform && typeof value.platform === 'object');
  const names = ['architecture', 'operatingSystem', 'dockerVersion'];
  requireValid(Object.entries(value.platform).every(([name, fact]) => names.includes(name) && text(fact)));
}
function hostUsageObservation(value: RuntimeObservation): void {
  if (value.hostUsage === undefined) return;
  const usage = value.hostUsage;
  requireValid(value.status === 'known' && usage && typeof usage === 'object');
  requireValid(Object.keys(usage).every((key) => key === 'cpuUsedMillis' || key === 'memoryAvailableBytes'));
  requireValid(integer(usage.memoryAvailableBytes) && usage.memoryAvailableBytes <= value.capacity.memoryBytes);
  if (usage.cpuUsedMillis !== undefined)
    requireValid(integer(usage.cpuUsedMillis) && usage.cpuUsedMillis <= value.capacity.cpuMillis);
}
function provenance(value: RuntimeObservation): void {
  const sources = value.capacityProvenance;
  requireValid(sources && typeof sources === 'object');
  requireValid(
    ['cpuMillis', 'memoryBytes'].every((key) =>
      ['docker-info', 'synthetic', 'unavailable'].includes(sources[key as 'cpuMillis']),
    ),
  );
  requireValid(
    ['pids', 'outputBytes', 'stagingBytes'].every((key) =>
      ['configured-policy', 'synthetic'].includes(sources[key as 'pids']),
    ),
  );
  requireValid(['statfs', 'synthetic', 'unavailable'].includes(value.diskSource) && value.physicalPidCapacity === null);
  requireValid(
    value.daemonId === null || (typeof value.daemonId === 'string' && /^[A-Za-z0-9:._-]{1,128}$/u.test(value.daemonId)),
  );
  if (value.status === 'known') {
    requireValid(value.daemonId !== null && value.diskSource !== 'unavailable');
    requireValid(sources.cpuMillis !== 'unavailable' && sources.memoryBytes !== 'unavailable');
  }
}
function guardObservation(value: RuntimeObservation): void {
  if (!value.guards) return;
  requireValid(value.guards.source === 'supervisor' && integer(value.guards.observedAt));
  requireValid(Array.isArray(value.guards.controls) && value.guards.controls.length <= 2);
  requireValid(value.guards.controls.every((control) => control === 'timeout' || control === 'output'));
}
function idleObservation(value: RuntimeObservation): void {
  if (value.idle) {
    requireValid(text(value.idle.source) && integer(value.idle.observedAt));
    requireValid(value.idle.value === null || typeof value.idle.value === 'boolean');
  }
}
function thermalObservation(value: RuntimeObservation): void {
  if (value.thermal) {
    requireValid(text(value.thermal.source) && integer(value.thermal.observedAt));
    requireValid(
      value.thermal.celsius === null ||
        (Number.isFinite(value.thermal.celsius) && value.thermal.celsius >= -100 && value.thermal.celsius <= 300),
    );
  }
}
function release(input: Extract<AdmissionCommand, { kind: 'release' }>): void {
  const value = input.evidence;
  requireValid(value && value.authority === 'supervisor');
  scope(value.key);
  requireValid(text(value.createToken) && digest(value.specDigest) && text(value.runtimeId));
  requireValid(value.runtime && ['stopped', 'absent'].includes(value.runtime.state));
  requireValid(
    value.runtime.source === 'supervisor' && integer(value.runtime.observedAt) && text(value.runtime.evidenceId),
  );
  requireValid(value.collection && ['finished', 'failed'].includes(value.collection.state));
  requireValid(integer(value.collection.observedAt) && text(value.collection.evidenceId));
  requireValid(value.launch);
  launchIdentity(value.launch);
  requireValid(text(value.launch.settlementId));
}
function launchIdentity(value: { epoch: number; startToken: string | null }): void {
  requireValid(value.epoch === 0 || value.epoch === 1);
  requireValid(value.epoch === 0 ? value.startToken === null : text(value.startToken as string));
}
function settlement(value: LaunchSettlement): void {
  requireValid(value && value.authority === 'supervisor');
  scope(value.key);
  requireValid(text(value.createToken) && digest(value.specDigest) && text(value.runtimeId));
  launchIdentity(value);
  requireValid(['completed', 'retired', 'unknown'].includes(value.disposition));
  requireValid(integer(value.settledAt, 8_640_000_000_000_000) && text(value.evidenceId));
  if (value.epoch === 0) requireValid(value.disposition !== 'completed');
}
function ownership(input: AdmissionCommand): void {
  if ('key' in input) scope(input.key);
  switch (input.kind) {
    case 'admit':
      admitInput(input);
      return;
    case 'claimCreate':
      requireValid(digest(input.specDigest));
      return;
    case 'claimStart':
      requireValid(integer(input.now, 8_640_000_000_000_000));
      bindingInput(input);
      return;
    case 'bindRuntime':
      bindingInput(input);
      return;
    case 'reservation':
    case 'abortUnstarted':
      return;
    default:
      throw new Error('invalid_input');
  }
}
function bindingInput(input: { createToken: string; specDigest: string; runtimeId: string }): void {
  requireValid(text(input.createToken) && digest(input.specDigest) && text(input.runtimeId));
}
function admitInput(input: Extract<AdmissionCommand, { kind: 'admit' }>): void {
  requireValid(integer(input.now, 8_640_000_000_000_000));
  requireValid(integer(input.sourceOrdinal) && input.sourceOrdinal > 0);
}
export function configDigest(config: unknown): string {
  const copy: unknown = JSON.parse(encodeJson(config, RUNNER_MAXIMUM_CONFIG_BYTES));
  return createHash('sha256').update(canonical(copy)).digest('hex');
}
export function admissionInput(input: AdmissionCommand): AdmissionCommand {
  if (isOfferCommand(input)) {
    const copy = captureAdmissionOffer(input);
    identity(copy.validation);
    requireValid(configDigest(copy.offer.config) === copy.validation.configDigest);
    return copy;
  }
  const copy = JSON.parse(encodeJson(input, 65_536)) as AdmissionCommand;
  requireValid(copy && typeof copy === 'object');
  switch (copy.kind) {
    case 'configure':
      configuration(copy.configuration);
      break;
    case 'observe':
      observation(copy.observation);
      break;
    case 'capacityPolicy':
      capacityPolicyInput(copy);
      break;
    case 'reservations':
      admissionPage(copy);
      break;
    case 'release':
      release(copy);
      break;
    case 'settleLaunch':
      settlement(copy.settlement);
      break;
    default:
      ownership(copy);
  }
  encodeJson(copy, 65_536);
  return copy;
}
/** Classification never reads caller properties through accessors. */
export function isOfferCommand(input: unknown): boolean {
  if (typeof input !== 'object' || input === null) return false;
  const descriptor = Object.getOwnPropertyDescriptor(input, 'kind');
  return descriptor !== undefined && 'value' in descriptor && descriptor.value === 'offer';
}
function admissionPage(value: { limit: number; cursor?: number }): void {
  requireValid(integer(value.limit, 100) && value.limit > 0);
  if (value.cursor !== undefined) requireValid(integer(value.cursor));
}
