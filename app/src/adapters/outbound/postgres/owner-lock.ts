import { createHash } from 'node:crypto';

/**
 * The session advisory lock key for an installation's metadata (decision 044: one owner): the
 * first 64 bits of a domain-separated SHA-256 of the installation ID, as a signed `bigint` in
 * decimal text. Two backends of one installation contend for the same key; different
 * installations sharing a database do not.
 */
export function ownerLockKey(installationId: string): string {
  const digest = createHash('sha256').update(`beetle.metadata.owner.v1\u0000${installationId}`).digest();
  return BigInt.asIntN(64, digest.readBigUInt64BE(0)).toString();
}
