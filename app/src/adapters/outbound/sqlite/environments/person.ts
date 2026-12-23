import { actingCaller, actingPerson, actingUser } from '../access/attribution.js';

/**
 * Whose local values apply: the signed-in person, or the owner of a loopback installation who has no user record.
 * A machine identity and system work have none.
 */
export function personKey(): string | null {
  const user = actingUser();
  if (user) return user;
  return !actingCaller() && actingPerson() ? 'owner' : null;
}
