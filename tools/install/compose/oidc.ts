import { clientSecret } from '../../../app/src/bootstrap/oidc-configuration.js';
import { ProvisionError } from '../types.js';

const names = [
  'BEETLE_OIDC_ISSUER',
  'BEETLE_OIDC_CLIENT_ID',
  'BEETLE_OIDC_OWNER_EMAIL',
  'BEETLE_OIDC_BACKCHANNEL_ORIGIN',
  'BEETLE_OIDC_API_AUDIENCE',
] as const;

/**
 * Decision 058: `NAME=value` entries of the OIDC settings for the upgrade candidate backend, in
 * memory only; empty when none is set. The candidate mounts no secret file, so a
 * BEETLE_OIDC_CLIENT_SECRET_FILE is read here and handed over as BEETLE_OIDC_CLIENT_SECRET.
 * The candidate validates every value as the backend does.
 */
export async function composeOidcEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Promise<readonly string[]> {
  const set = (name: string) => environment[name] !== undefined && environment[name] !== '';
  if (![...names, 'BEETLE_OIDC_CLIENT_SECRET', 'BEETLE_OIDC_CLIENT_SECRET_FILE'].some(set)) return Object.freeze([]);
  const entries: string[] = [];
  for (const name of names) {
    const value = environment[name];
    if (!value) continue;
    if (value.length > 4096 || value.includes('\0')) throw new ProvisionError('invalid_input');
    entries.push(`${name}=${value}`);
  }
  try {
    entries.push(`BEETLE_OIDC_CLIENT_SECRET=${await clientSecret(environment)}`);
  } catch (error) {
    throw new ProvisionError('invalid_input', { cause: error });
  }
  return Object.freeze(entries);
}
