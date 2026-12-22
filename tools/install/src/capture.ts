import { captureStores } from './store-marker.js';
import { createHash } from 'node:crypto';
import { isAbsolute, normalize } from 'node:path';
import { performance } from 'node:perf_hooks';
import { encodeCanonicalJson, validate } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { MetadataSetup, ProvisionContext, ProvisionRequest } from '../types.js';
import { ProvisionError } from '../types.js';
import { parseEngineProviderSettings } from '../../../agent/src/engine-provider/index.js';
import { captureNames } from './image-names.js';

export function requireInput(condition: unknown): asserts condition {
  if (!condition) throw new ProvisionError('invalid_input');
}
export function fields(value: unknown, names: readonly string[]): asserts value is Record<string, unknown> {
  requireInput(value !== null && typeof value === 'object' && !Array.isArray(value));
  requireInput(Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name)));
}
export function path(value: unknown, maximum = 1024): asserts value is string {
  requireInput(typeof value === 'string' && value.length > 1 && value.length <= maximum);
  requireInput(
    isAbsolute(value) &&
      normalize(value) === value &&
      !Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127),
  );
}
function origin(value: unknown, privateOnly: boolean): void {
  requireInput(typeof value === 'string' && value.length <= 2048);
  const url = new URL(value);
  requireInput(url.origin === value && (url.protocol === 'http:' || (!privateOnly && url.protocol === 'https:')));
}
function optionalFields(r: ProvisionRequest): string[] {
  return ['exportEngine', 'agentIdentity', 'engineProvider'].filter((name) => Object.hasOwn(r, name));
}
function requestValues(r: ProvisionRequest): void {
  fields(r, [
    'root',
    'uid',
    'gid',
    'externalOrigin',
    'agentOrigin',
    'dockerSocket',
    'agentContainer',
    'agentImage',
    'engineImage',
    'targetNetwork',
    'installationValues',
    'agentPolicy',
    'engine',
    ...optionalFields(r),
  ]);
  if (Object.hasOwn(r, 'engineProvider')) requireInput(parseEngineProviderSettings(r.engineProvider) !== undefined);
  if (Object.hasOwn(r, 'agentIdentity')) requireInput(r.agentIdentity === 'socket-group-drop-v1');
  path(r.root, 400);
  path(r.dockerSocket);
  ownership(r);
  origin(r.externalOrigin, false);
  origin(r.agentOrigin, true);
  for (const name of [r.agentContainer, r.targetNetwork])
    requireInput(typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u.test(name));
  for (const image of [r.agentImage, r.engineImage, ...(r.exportEngine ? [r.exportEngine.image] : [])])
    requireInput(typeof image === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,255}$/u.test(image));
  requireInput(validateApi('InstallationValues', r.installationValues).ok);
}
function ownership(r: ProvisionRequest): void {
  requireInput(Number.isInteger(r.uid) && r.uid > 0 && r.uid <= 999999999 && r.uid === process.getuid?.());
  requireInput(Number.isInteger(r.gid) && r.gid > 0 && r.gid <= 999999999 && r.gid === process.getgid?.());
}
function engineValues(r: ProvisionRequest): void {
  const e = r.engine;
  fields(e, ['manifest', 'manifestId', 'profileId', 'catalogVersion', 'configVersion', 'tmpfsBytes']);
  requireInput(validate('EngineManifest', e.manifest).ok && e.manifest.engineId === 'k6');
  for (const id of [e.manifestId, e.profileId])
    requireInput(typeof id === 'string' && /^[A-Za-z0-9_.-]{1,128}$/u.test(id));
  requireInput(Number.isSafeInteger(e.catalogVersion) && e.catalogVersion > 0 && e.configVersion === 1);
  requireInput(Number.isSafeInteger(e.tmpfsBytes) && e.tmpfsBytes > 0);
  checkExportEngine(r);
  const supported = r.installationValues.supportedProfiles;
  requireInput(
    supported.length === 1 &&
      supported[0] === e.profileId &&
      r.installationValues.runDefaults.engineProfile === e.profileId,
  );
}
export const canonical = (value: unknown): string => encodeCanonicalJson(value, 262_144);
export const digest = (value: string): string => createHash('sha256').update(value).digest('hex');
export interface Captured {
  request: ProvisionRequest;
  context: ProvisionContext;
  requestDigest: string;
}
export function capture(request: ProvisionRequest, context: ProvisionContext): Captured {
  try {
    const json = canonical(request);
    const r = JSON.parse(json) as ProvisionRequest;
    requestValues(r);
    engineValues(r);
    const signal = context.signal;
    const deadline = context.deadline;
    requireInput(signal instanceof AbortSignal && Number.isFinite(deadline) && deadline <= performance.now() + 30_000);
    const agentWorkerUrl = new URL(context.agentWorkerUrl.href);
    const backendWorkerUrl = new URL(context.backendWorkerUrl.href);
    requireInput(agentWorkerUrl.protocol === 'file:' && backendWorkerUrl.protocol === 'file:');
    const transport = context.docker;
    const docker = { request: transport.request.bind(transport) };
    // Decision 040: references to inspect, outside the digest; same roles as the request.
    const images = context.images === undefined ? undefined : captureNames(context.images);
    if (images) requireInput((images.export !== undefined) === Boolean(r.exportEngine));
    // Decision 044: the redacted artefact store settings, outside the digest; checked when bound.
    const stores = captureStores(context.stores);
    // Plan P6: the metadata database's redacted settings and its connector, outside the digest.
    const metadata = captureMetadata(context.metadata);
    return {
      request: r,
      requestDigest: digest(json),
      context: {
        docker,
        signal,
        deadline,
        agentWorkerUrl,
        backendWorkerUrl,
        ...(images ? { images } : {}),
        ...(stores ? { stores } : {}),
        ...(metadata ? { metadata } : {}),
      },
    };
  } catch (cause) {
    throw new ProvisionError('invalid_input', { cause });
  }
}
function captureMetadata(value: ProvisionContext['metadata']): MetadataSetup | undefined {
  if (value === undefined || value === null) return undefined;
  requireInput(typeof value.location === 'function' && value.settings?.kind === 'postgres');
  const location = value.location.bind(value);
  return Object.freeze({ settings: Object.freeze(structuredClone(value.settings)), location });
}
export function check(context: Pick<ProvisionContext, 'signal' | 'deadline'>): void {
  if (context.signal.aborted) throw new ProvisionError('cancelled');
  if (performance.now() >= context.deadline) throw new ProvisionError('deadline');
}

function checkExportEngine(r: ProvisionRequest): void {
  const e = r.exportEngine;
  if (e === undefined) return;
  fields(e, [
    'image',
    'sourceProfileId',
    'manifest',
    'manifestId',
    'profileId',
    'catalogVersion',
    'configVersion',
    'tmpfsBytes',
  ]);
  requireInput(e.sourceProfileId === r.engine.profileId && e.profileId !== r.engine.profileId);
  requireInput(validate('EngineManifest', e.manifest).ok && e.manifest.engineId === 'k6');
  requireInput(e.manifest.schemas.result === 'https://beetle-lab.dev/contracts/runner/v1/export-result');
  exportNetwork(e.manifest);
  for (const id of [e.manifestId, e.profileId])
    requireInput(typeof id === 'string' && /^[A-Za-z0-9_.-]{1,128}$/u.test(id));
  requireInput(Number.isSafeInteger(e.catalogVersion) && e.catalogVersion > 0 && e.configVersion === 1);
  requireInput(Number.isSafeInteger(e.tmpfsBytes) && e.tmpfsBytes > 0);
}

function exportNetwork(manifest: ProvisionRequest['engine']['manifest']): void {
  requireInput(
    manifest.capabilities.includes('standalone-export-v1') &&
      !manifest.network.required &&
      manifest.network.profile === 'none',
  );
}
