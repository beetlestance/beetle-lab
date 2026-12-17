import { afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { LocalSessionRecord, LocalSessionStore } from '../../src/ports/local-session.js';
import type { OidcOwner, OidcOwnerRecord, OidcOwnerStore } from '../../src/ports/oidc-owner.js';
import type { AutomationTokenStore } from '../../src/ports/automation-token.js';
import { fixture } from '../../src/adapters/inbound/http/session/test-fixture.js';
import { startProvider } from './provider.js';
import type { Approval, ProviderMode, SyntheticProvider } from './provider.js';

export const LAB = 'https://lab.example.test';
export const HOST = 'lab.example.test';
export const OIDC = '/api/v2/auth/oidc';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

export function sessionStore(initial: LocalSessionRecord = { version: 0, session: null }) {
  let record = initial;
  const store: LocalSessionStore = {
    load: async () => record,
    save: async (expectedVersion, session) => {
      if (record.version !== expectedVersion) throw new Error('conflict');
      record = { version: expectedVersion + 1, session };
      return record;
    },
  };
  return { store, value: () => record };
}
export function ownerStore(initial: OidcOwnerRecord = { version: 0, owner: null }) {
  let record = initial;
  let failing = false;
  const store: OidcOwnerStore = {
    load: async () => {
      if (failing) throw new Error('unavailable');
      return record;
    },
    save: async (expectedVersion: number, owner: OidcOwner) => {
      if (record.version !== expectedVersion) throw new Error('conflict');
      record = { version: expectedVersion + 1, owner };
      return record;
    },
  };
  return { store, value: () => record, fail: (value: boolean) => (failing = value) };
}

/** A network installation with OIDC against a fresh synthetic provider; closed after each test. */
export async function oidcInstallation(
  options: {
    mode?: ProviderMode;
    sessions?: ReturnType<typeof sessionStore>;
    owners?: ReturnType<typeof ownerStore>;
    provider?: SyntheticProvider;
    tokens?: AutomationTokenStore;
  } = {},
) {
  const provider = options.provider ?? (await startProvider(options.mode));
  const sessions = options.sessions ?? sessionStore();
  const owners = options.owners ?? ownerStore();
  const f = fixture({
    externalOrigin: LAB,
    access: 'network',
    automatic: { initial: sessions.value(), store: sessions.store },
    oidc: { settings: provider.settings, owners: owners.store, initialOwner: owners.value() },
    ...(options.tokens ? { automationToken: { initial: await options.tokens.load(), store: options.tokens } } : {}),
  });
  closers.push(() => f.server.close(), provider.close);
  const server: FastifyInstance = f.server;
  const start = (query = '', headers: Record<string, string> = {}) =>
    server.inject({ url: `${OIDC}/start${query}`, headers: { host: HOST, ...headers } });
  const callback = (query: string, headers: Record<string, string> = {}) =>
    server.inject({ url: `${OIDC}/callback?${query}`, headers: { host: HOST, ...headers } });
  /** Start, let the provider approve, return the callback parts for the test to send or alter. */
  async function begin(approval: Approval = {}, query = '') {
    const started = await start(query);
    const loginCookie = String(started.headers['set-cookie']).split(';')[0]!;
    const location = String(started.headers.location);
    const { code, state } = provider.approve(location, approval);
    return { started, location, loginCookie, code, state };
  }
  async function signIn(approval: Approval = {}, query = '') {
    const parts = await begin(approval, query);
    const response = await callback(`code=${parts.code}&state=${parts.state}`, { cookie: parts.loginCookie });
    const cookies = ([] as string[]).concat(response.headers['set-cookie'] ?? []);
    const session = cookies.find((value) => value.startsWith('beetle_session='));
    return { ...parts, response, cookies, cookie: session?.split(';')[0] };
  }
  const readSession = (cookie?: string) =>
    server.inject({ url: '/api/v2/auth/session', headers: { host: HOST, ...(cookie ? { cookie } : {}) } });
  return { ...f, provider, sessions, owners, start, callback, begin, signIn, readSession };
}
/** The reason and return path of a redirect to the sign-in page. */
export function reason(location: unknown): { reason: string | null; returnTo: string | null } {
  const url = new URL(String(location));
  return { reason: url.searchParams.get('sign_in'), returnTo: url.searchParams.get('return_to') };
}
