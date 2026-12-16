/** Domain separation for the release identity (decision 057). */
export const COPY_RELEASE_PREFIX = 'beetle-lab.output-copy-release.v1\n';

/**
 * The deterministic `deletionId` the backend uses when it acknowledges a finalised attempt to the
 * agent. A later deletion of the same Run reuses it, so the agent sees one exact retirement
 * request. Version nibble 4 and variant 8 keep it a valid lowercase UUID; it is not secret.
 */
export function copyReleaseId(attemptId: string, digest: (value: string) => string): string {
  if (!/^[0-9a-f-]{36}$/.test(attemptId)) throw new Error('Invalid copy release attempt');
  const hex = digest(COPY_RELEASE_PREFIX + attemptId);
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('Invalid copy release digest');
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
