import { randomBytes } from 'node:crypto';
import type { LoginChecks } from './oidc-client.js';
import { sessionCookie } from './headers.js';
import { equalSecret } from './state.js';

/** Why a sign-in did not finish; the sign-in page explains each one (decision 058). */
export type SignInReason =
  'busy' | 'unavailable' | 'expired' | 'failed' | 'email_unverified' | 'not_owner' | 'disabled';

export const OIDC_PATH = '/api/v2/auth/oidc';
export const LOGIN_COOKIE = '__Host-beetle_oidc';
const LOGIN_SECONDS = 300;
const MAX_PENDING = 1024;
const MAX_RETURN = 2048;
const STARTS_PER_MINUTE = 10;

interface Login extends LoginChecks {
  readonly deadline: number;
  readonly returnTo: string;
}
const random = () => randomBytes(32).toString('base64url');

/** The browser-bound login cookie: `__Host-` (Secure, Path=/, no Domain), Lax so the provider's redirect carries it. */
export function loginCookie(value: string, clear = false): string {
  return `${LOGIN_COOKIE}=${value}; Max-Age=${clear ? 0 : LOGIN_SECONDS}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}
/** The login cookie's value; absent when missing, malformed or sent more than once. */
export function presentedLogin(headers: ReadonlyMap<string, readonly string[]>): string | undefined {
  try {
    return sessionCookie(headers, LOGIN_COOKIE);
  } catch {
    return undefined;
  }
}
/**
 * A same-site path to return to after sign-in, never under /api/ and never another origin;
 * anything else is the home page.
 */
export function onSite(target: string | null, origin: URL): string {
  if (!target?.startsWith('/') || target.startsWith('//') || target.length > MAX_RETURN) return origin.href;
  if (/[\\\p{Cc}]/u.test(target) || !URL.canParse(target, origin.href)) return origin.href;
  const url = new URL(target, origin);
  if (url.origin !== origin.origin || url.pathname.startsWith('/api/')) return origin.href;
  return url.href;
}
/** The sign-in page with a reason and where to return; never an email, token or provider answer. */
export function reasonPage(origin: URL, reason: SignInReason, returnTo?: string): string {
  const page = new URL('/', origin);
  page.searchParams.set('sign_in', reason);
  if (returnTo) {
    const back = new URL(returnTo);
    const path = back.pathname + back.search + back.hash;
    if (path !== '/') page.searchParams.set('return_to', path);
  }
  return page.href;
}

/**
 * In-memory logins: at most 1,024, each for 5 minutes, taken once. A new start from the same
 * browser replaces its earlier login. Starts share one fixed window of 10 a minute: behind the
 * bundled proxy every request has the same peer, so no per-client limit is possible.
 */
export class PendingLogins {
  private readonly logins = new Map<string, Login>();
  private windowStart: number;
  private starts = 0;
  constructor(private readonly monotonicNow: () => number) {
    this.windowStart = monotonicNow();
  }
  admitStart(): boolean {
    const now = this.monotonicNow();
    if (now - this.windowStart >= 60_000) {
      this.windowStart = now;
      this.starts = 0;
    }
    this.starts += 1;
    return this.starts <= STARTS_PER_MINUTE;
  }
  /** A new login, or undefined when the table is full of unexpired logins. */
  begin(earlier: string | undefined, returnTo: string): { key: string; login: Login } | undefined {
    const now = this.monotonicNow();
    for (const [key, login] of this.logins) if (login.deadline <= now) this.logins.delete(key);
    if (earlier !== undefined) this.logins.delete(earlier);
    if (this.logins.size >= MAX_PENDING) return undefined;
    const key = random();
    const login = {
      state: random(),
      nonce: random(),
      verifier: random(),
      deadline: now + LOGIN_SECONDS * 1000,
      returnTo,
    };
    this.logins.set(key, login);
    return { key, login };
  }
  drop(key: string): void {
    this.logins.delete(key);
  }
  /** The login once: its cookie, one `state` parameter equal in constant time, and not expired. */
  take(key: string | undefined, states: readonly string[]): Login | undefined {
    const login = key === undefined ? undefined : this.logins.get(key);
    if (!login || key === undefined) return undefined;
    if (states.length !== 1 || !equalSecret(states[0], login.state)) return undefined;
    this.logins.delete(key);
    return login.deadline > this.monotonicNow() ? login : undefined;
  }
  clear(): void {
    this.logins.clear();
  }
}
