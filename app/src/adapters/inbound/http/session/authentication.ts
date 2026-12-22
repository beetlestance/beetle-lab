import type { BrowserSession } from '@beetle/contracts/api';
import type { Principal } from '../../../../domain/access/index.js';
import { ApiFault } from '../api-errors.js';
import type { UserSessions } from './user-sessions.js';

/** A browser session's view and the principal it stands for, resolved for this one request. */
export interface Authenticated {
  readonly view: BrowserSession;
  readonly principal: Principal;
}
export type SessionAuth = (cookie: string | undefined, logoutReplay: boolean) => Promise<Authenticated>;

/** Loopback profiles: the one session means the one implicit owner (decision 077, point 7). */
export function localSessionAuth(
  authenticate: (cookie: string | undefined, logoutReplay?: boolean) => BrowserSession,
  principal: Principal,
): SessionAuth {
  return async (cookie, logoutReplay) => ({ view: authenticate(cookie, logoutReplay), principal });
}
/** Network profiles: a signed-in user's session; no cookie or an unknown one asks to sign in. */
export function userSessionAuth(sessions: UserSessions): SessionAuth {
  return async (cookie) => {
    try {
      return await sessions.authenticate(cookie);
    } catch (error) {
      throw error instanceof ApiFault && error.code === 'unpaired' ? new ApiFault('sign_in_required') : error;
    }
  };
}
