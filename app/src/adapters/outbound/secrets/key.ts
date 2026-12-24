import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { link, open, readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { SealedSecret, SecretBinding } from '../../../ports/secrets.js';

/** Decision 088: AES-256-GCM with a fresh nonce for every write, bound to where the secret lives. */
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export interface SecretKey {
  readonly id: string;
  readonly bytes: Buffer;
}
const keyId = (bytes: Buffer): string =>
  createHash('sha256').update('beetle-lab.secret-key.v1\n').update(bytes).digest('hex').slice(0, 16);
const keyOf = (bytes: Buffer): SecretKey => ({ id: keyId(bytes), bytes });
const absent = (error: unknown) => (error as { code?: unknown } | null)?.code === 'ENOENT';

/** The key in a file, null when there is no file. Any other fault throws, without the content. */
export async function readSecretKey(path: string): Promise<SecretKey | null> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (absent(error)) return null;
    throw new Error('Secrets key file cannot be read', { cause: error });
  }
  const bytes = Buffer.from(text.trim(), 'base64');
  if (bytes.length !== KEY_BYTES || bytes.toString('base64') !== text.trim())
    throw new Error('Secrets key file is not a key');
  return keyOf(bytes);
}
async function writeSynced(path: string, text: string): Promise<void> {
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(text);
    await file.sync();
  } finally {
    await file.close();
  }
}
async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}
/**
 * The key appears whole or not at all: written and synced under another name, then linked into place, which never
 * replaces a file that is there. A failed or half write leaves nothing under the key's name.
 */
export async function createSecretKey(path: string): Promise<SecretKey> {
  const bytes = randomBytes(KEY_BYTES);
  const draft = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    await writeSynced(draft, `${bytes.toString('base64')}\n`);
    await link(draft, path);
  } finally {
    await rm(draft, { force: true });
  }
  await syncDirectory(dirname(path));
  return keyOf(bytes);
}
const bound = (place: SecretBinding): Buffer =>
  Buffer.from(
    JSON.stringify([
      1,
      place.organizationId,
      place.environmentId,
      place.level,
      place.owner,
      place.name,
      place.destination,
    ]),
  );
export function seal(key: SecretKey, place: SecretBinding, value: string): SealedSecret {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key.bytes, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(bound(place));
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { keyId: key.id, nonce: nonce.toString('base64'), data: data.toString('base64') };
}
/** Null when the key is another one, or the row is not the one that was sealed. */
export function unseal(key: SecretKey, place: SecretBinding, sealed: SealedSecret): string | null {
  if (sealed.keyId !== key.id) return null;
  try {
    const data = Buffer.from(sealed.data, 'base64');
    const nonce = Buffer.from(sealed.nonce, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key.bytes, nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(bound(place));
    decipher.setAuthTag(data.subarray(data.length - TAG_BYTES));
    return Buffer.concat([decipher.update(data.subarray(0, -TAG_BYTES)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
