import { StoreBindingError, storeBindingHints } from './store-binding.js';
import { MetadataBindingError, metadataBindingHints } from './metadata-binding.js';
import { OidcConfigurationError, oidcConfigurationHints } from './oidc-configuration.js';

const knownCodes = new Set<unknown>([
  'configuration',
  'binding_changed',
  'store_move_required',
  'data_directory',
  'listener',
  'invalid_input',
  'conflict',
  'not_found',
  'queue_full',
  'closed',
  'unavailable',
  'internal',
  'owned',
  'schema_newer',
  'stale_generation',
  'quota_exceeded',
  'cursor_expired',
  'expired_key',
  'recovery_required',
  'startup_timeout',
  'EACCES',
  'EPERM',
  'ENOENT',
  'ENOSPC',
  'EIO',
  'EBUSY',
  'EADDRINUSE',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EROFS',
  'EMFILE',
  'ENFILE',
]);
/** Error text and stacks can contain secrets; expose only bounded fixed codes. */
export function failureCodes(error: unknown): readonly string[] {
  const codes: string[] = [];
  const seen = new Set<Error>();
  try {
    while (error instanceof Error && codes.length < 4 && !seen.has(error)) {
      seen.add(error);
      const code: unknown = Object.getOwnPropertyDescriptor(error, 'code')?.value;
      codes.push(knownCodes.has(code) ? (code as string) : 'unknown');
      error = Object.getOwnPropertyDescriptor(error, 'cause')?.value;
    }
  } catch {
    /* Untrusted descriptors must not interrupt shutdown. */
  }
  return codes.length ? codes : ['unknown'];
}
/**
 * Fixed operator text for a failed start. A startup timeout means the database made no
 * open or migration progress for 5 s (decision 041), so it names storage, not configuration.
 */
export function startupFailureMessage(error: unknown): string {
  if (failureCodes(error).includes('startup_timeout'))
    return 'Beetle Lab backend startup failed. Storage made no progress for 5 seconds while opening the database; the data volume is slow or stalled.\n';
  if (failureCodes(error).includes('store_move_required')) return storeMoveMessage;
  const store = storeRefusal(error);
  if (store) return `Beetle Lab backend startup failed: ${store.code}. ${storeBindingHints[store.reason]}`;
  const metadata = metadataRefusal(error);
  if (metadata) return `Beetle Lab backend startup failed: ${metadata.code}. ${metadataBindingHints[metadata.reason]}`;
  const cause: unknown = error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'cause')?.value : undefined;
  if (cause instanceof OidcConfigurationError)
    return `Beetle Lab backend startup failed: configuration. ${oidcConfigurationHints[cause.reason]}`;
  return 'Beetle Lab backend startup failed. Check installation configuration and storage.\n';
}
const storeMoveMessage =
  'Beetle Lab backend startup failed: store_move_required. An artefact store move has not finished: rerun `setup store move artefacts` with the same --to and --operation-id.\n';
/** The store-binding refusal a startup failure wraps (decision 044), whose fixed hint names the fix. */
function storeRefusal(error: unknown): StoreBindingError | undefined {
  const cause: unknown = error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'cause')?.value : undefined;
  return error instanceof StoreBindingError ? error : cause instanceof StoreBindingError ? cause : undefined;
}
/** The metadata binding refusal (plan P5) anywhere in the first three causes. */
function metadataRefusal(error: unknown): MetadataBindingError | undefined {
  let current = error;
  for (let depth = 0; depth < 3 && current instanceof Error; depth++) {
    if (current instanceof MetadataBindingError) return current;
    current = Object.getOwnPropertyDescriptor(current, 'cause')?.value;
  }
  return current instanceof MetadataBindingError ? current : undefined;
}
export function reportFailure(
  event: 'startup_failed' | 'shutdown_failed' | 'storage_failed' | 'agent_failed' | 'shutdown_deadline',
  error: unknown,
): void {
  try {
    process.stderr.write(`${JSON.stringify({ component: 'backend', event, codes: failureCodes(error) })}\n`);
  } catch {
    /* Diagnostics must not prevent cleanup or failure exit. */
  }
}
