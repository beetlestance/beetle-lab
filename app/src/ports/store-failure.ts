/**
 * Decision 078: the metadata codes that mean the store itself cannot be relied on. Every other
 * refusal is about the one request, so about the one attempt whose evidence it carried.
 */
const FATAL = new Set(['unavailable', 'closed', 'owned', 'schema_newer', 'read_only']);

export function storeFailed(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = Object.getOwnPropertyDescriptor(error, 'code')?.value as unknown;
  return typeof code === 'string' && FATAL.has(code);
}
