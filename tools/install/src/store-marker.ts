import { writeS3InstallationMarker } from '../../../app/src/adapters/outbound/object-store/index.js';
import type { S3Seam } from '../../../app/src/adapters/outbound/object-store/index.js';
import { artefactStoreBinding, s3StoreConfig } from '../../../app/src/bootstrap/store-binding.js';
import type { ArtefactBinding, ArtefactStoreSettings, StoreBinding } from '../../../app/src/bootstrap/store-binding.js';
import { ProvisionError } from '../types.js';
import type { ProvisionContext } from '../types.js';

/** Bound of the marker write, including its retries; never beyond the operation's deadline. */
const MARKER_TIMEOUT_MS = 10_000;

/** The redacted settings the caller passed, copied and frozen; `null` or absent is local. */
export function captureStores(value: unknown): ArtefactStoreSettings | undefined {
  if (value === undefined || value === null) return undefined;
  return Object.freeze(structuredClone(value)) as ArtefactStoreSettings;
}
/** The adapter's fixed port code; its errors carry no other data. */
function portCode(error: unknown): unknown {
  return error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
}
function provisionCode(error: unknown): ProvisionError {
  // Another installation's marker: this bucket and prefix already belong to someone else.
  if (portCode(error) === 'integrity') return new ProvisionError('conflict', { cause: error });
  if (portCode(error) === 'invalid_input') return new ProvisionError('invalid_input', { cause: error });
  return new ProvisionError('io', { cause: error });
}

/**
 * Decision 044: a fresh installation records an artefact store binding only together with the
 * store's marker object. The marker is written once (`If-None-Match: *`) before anything is
 * written locally, so an unreachable store leaves no partial installation behind.
 */
export async function bindArtefactStore(
  settings: ArtefactStoreSettings,
  installationId: string,
  context: Pick<ProvisionContext, 'deadline'>,
  seam?: S3Seam,
): Promise<StoreBinding> {
  let binding: ArtefactBinding;
  try {
    binding = artefactStoreBinding(settings, installationId);
  } catch (cause) {
    throw new ProvisionError('invalid_input', { cause });
  }
  const timeoutMs = Math.floor(Math.min(MARKER_TIMEOUT_MS, context.deadline - performance.now()));
  if (timeoutMs < 1) throw new ProvisionError('deadline');
  try {
    await writeS3InstallationMarker(s3StoreConfig(binding.artefacts), { timeoutMs, ...(seam ? { seam } : {}) });
  } catch (error) {
    throw provisionCode(error);
  }
  return binding;
}
