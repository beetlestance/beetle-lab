import { createApiClient, createInputTransferClient } from '@beetle/contracts/api';
import type {
  ApiClient,
  ApiClientResult,
  ApiClientFailure,
  BrowserSession,
  InputTransferClient,
} from '@beetle/contracts/api';
import { unknownOutcome } from '../../app/errors.js';
import { SessionTransferOwner } from './transfer-owner.js';

export interface SessionOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  autoOpen?: boolean;
}
export type SessionScreen = 'signed-out' | 'expired' | 'address-denied' | 'pairing-failed' | 'unreachable' | 'recovery';
export type SessionState =
  | { kind: 'checking' | 'pairing' | 'logging-out'; message: string }
  | {
      kind: 'unpaired' | 'unavailable';
      message: string;
      screen?: SessionScreen | undefined;
      /** The loopback origin a refusal named for a loopback browser (decision 035). */
      allowedOrigin?: string | undefined;
    }
  | {
      /** Decisions 058 and 077: a network installation signs people in through the OIDC provider. */
      kind: 'sign-in';
      message: string;
      screen?: 'signed-out' | 'expired' | undefined;
      /** The provider's host, or null when the sign-in facts could not be read. */
      provider: string | null;
    }
  | { kind: 'paired'; session: BrowserSession; client: ApiClient; transfers: InputTransferClient; generation: number };
interface Epoch {
  generation: number;
  abort: AbortController;
}
const pairIntro =
  'This installation uses pairing. Paste the one-time token Beetle printed when it started. It works once and is never shown again.';
const restart = 'Restart the service to get a fresh startup token if the previous token was used or expired.';
const lostPair = 'The pairing outcome is unknown. The one-time token may have been consumed.';
const checking = 'Checking your session';
/** Board copy (Session / Expired): sessions last 8 hours (LOCAL_SESSION_MS on the service). */
const expired =
  'Sessions last 8 hours. Reconnect to start a new one; nothing you saved is lost. A form you had open is not kept.';
const pairingFailed =
  'It was already used, has expired, or was mistyped. Tokens work once. Find the current token in Beetle’s startup output and paste it here.';
const unreachable =
  'The page loaded but the Beetle service did not reply. It may be starting, stopped, or upgrading. Nothing is retried in the background except this check.';
const addressDenied = 'Beetle only signs in a browser that opens it at the address it was started on.';
const signInIntro =
  'This installation signs people in through your identity provider. Anyone the provider admits can sign in; an administrator then grants access to workspaces.';
const signInAgain = {
  'signed-out':
    'You signed out of Beetle Lab. Your provider may keep you signed in there; use another account to choose again.',
  expired: 'Sessions last 8 hours. Sign in again; nothing you saved is lost. A form you had open is not kept.',
};
/** Paired cookies are gone for every tab; automatic profiles sign in again on reload, so only this tab is claimed. */
const signedOut = {
  paired:
    'You signed out of Beetle in this browser. It stays signed out until you reconnect, even if you reload other tabs.',
  automatic: 'You signed out of Beetle in this browser. This page stays signed out until you reconnect.',
};

/** One session epoch owns all resource requests; retiring it also discards App state. */
export class BrowserSessionGate {
  private state: SessionState = { kind: 'checking', message: checking };
  private epoch: Epoch = { generation: 0, abort: new AbortController() };
  private listeners = new Set<() => void>();
  private active = false;
  private accessMode: 'automatic' | 'paired' | 'oidc' = 'paired';
  private readonly transfers = new SessionTransferOwner(createInputTransferClient);
  constructor(private readonly options: SessionOptions) {}
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  start() {
    this.active = true;
    this.check();
  }
  stop() {
    this.active = false;
    this.epoch.abort.abort();
    this.state = { kind: 'checking', message: checking };
  }
  private current(epoch: Epoch) {
    return this.active && this.epoch === epoch && !epoch.abort.signal.aborted;
  }
  private publish(state: SessionState) {
    this.state = state;
    this.listeners.forEach((listener) => listener());
  }
  private begin(state: SessionState): Epoch {
    const previous = this.epoch;
    const next = { generation: previous.generation + 1, abort: new AbortController() };
    // Cleanup and subscribers may reenter: reserve and return this exact epoch.
    this.epoch = next;
    previous.abort.abort();
    if (this.current(next)) this.publish(state);
    return next;
  }
  private client(epoch: Epoch, headers: Readonly<Record<string, string>> = {}, observe = false): ApiClient {
    const fetcher = this.options.fetch ?? fetch;
    const scopedFetch: typeof fetch = async (input, init) => {
      const signal = init?.signal ? AbortSignal.any([init.signal, epoch.abort.signal]) : epoch.abort.signal;
      signal.throwIfAborted();
      const reply = await fetcher(input, { ...init, signal, credentials: 'same-origin' });
      if (observe && reply.status === 401 && this.current(epoch)) {
        this.ended();
      }
      if (!this.current(epoch)) {
        await reply.body?.cancel();
        throw new Error('Session retired');
      }
      return reply;
    };
    return createApiClient({ ...this.options, fetch: scopedFetch, headers });
  }
  private transferFetch(epoch: Epoch): typeof fetch {
    const fetcher = this.options.fetch ?? fetch;
    return async (input, init) => {
      const reply = await fetcher(input, init);
      if (reply.status === 401 && this.current(epoch)) this.ended();
      // The byte client owns late response body cancellation and its original promise.
      return reply;
    };
  }
  private ended() {
    if (this.accessMode === 'oidc') {
      void this.signIn(this.begin({ kind: 'checking', message: checking }), 'expired');
      return;
    }
    this.begin({
      kind: this.accessMode === 'automatic' ? 'unavailable' : 'unpaired',
      screen: 'expired',
      message: expired,
    });
  }
  private async accept(epoch: Epoch, session: BrowserSession) {
    if (!this.current(epoch)) return;
    this.accessMode = session.accessMode ?? 'paired';
    try {
      const transfers = await this.transfers.open(
        {
          baseUrl: this.options.baseUrl,
          headers: { 'X-Beetle-CSRF': session.csrfToken },
          fetch: this.transferFetch(epoch),
        },
        epoch.abort.signal,
      );
      if (!transfers || !this.current(epoch)) return;
      const client = this.client(epoch, { 'X-Beetle-CSRF': session.csrfToken }, true);
      if (!this.current(epoch)) return;
      this.publish({ kind: 'paired', session, client, transfers, generation: epoch.generation });
    } catch {
      if (this.current(epoch))
        this.publish({
          kind: 'unavailable',
          message:
            'The session could not open its transfers. Reload this page before continuing. Unacknowledged changes may have committed.',
        });
    }
  }
  reconnect = () => {
    if (this.state.kind === 'unpaired' && (this.state.screen === 'signed-out' || this.state.screen === 'expired')) {
      this.publish({ ...this.state, screen: undefined });
      return;
    }
    this.check();
  };
  check = () => {
    const epoch = this.begin({ kind: 'checking', message: checking });
    void this.readSession(epoch);
  };
  private async readSession(epoch: Epoch, context = '', automatic = this.options.autoOpen !== false) {
    if (!this.current(epoch)) return;
    const result = await this.client(epoch).getBrowserSession({ signal: epoch.abort.signal });
    if (!this.current(epoch)) return;
    if (result.ok) {
      await this.accept(epoch, result.value);
      return;
    }
    if (result.error.protocol?.code === 'sign_in_required') {
      await this.signIn(epoch);
      return;
    }
    if (automatic && localExchangeNeeded(result.error)) {
      await this.openLocal(epoch);
      return;
    }
    this.publish(rejectedSession(result.error, context));
  }
  /** The sign-in board: the provider named from the public facts; the browser navigates to sign in. */
  private async signIn(epoch: Epoch, screen?: 'signed-out' | 'expired') {
    this.accessMode = 'oidc';
    const facts = await this.client(epoch).getOidcSignIn({ signal: epoch.abort.signal });
    if (!this.current(epoch)) return;
    const provider = facts.ok ? facts.value.provider : null;
    const message = screen ? signInAgain[screen] : signInIntro;
    this.publish({ kind: 'sign-in', message, provider, ...(screen ? { screen } : {}) });
  }
  private async openLocal(epoch: Epoch) {
    const result = await this.client(epoch, { 'X-Beetle-Local': '1' }).openLocalBrowserSession({
      body: {},
      signal: epoch.abort.signal,
    });
    if (!this.current(epoch)) return;
    if (result.ok) {
      await this.accept(epoch, result.value);
      return;
    }
    if (result.error.status === 401) {
      this.publish({ kind: 'unpaired', message: pairIntro });
      return;
    }
    if (unknownOutcome(result.error)) {
      await this.recoverLocal(epoch);
      return;
    }
    this.publish({ kind: 'unavailable', ...refused(result.error) });
  }
  private async recoverLocal(epoch: Epoch) {
    const result = await this.client(epoch).getBrowserSession({ signal: epoch.abort.signal });
    if (!this.current(epoch)) return;
    if (result.ok) {
      await this.accept(epoch, result.value);
      return;
    }
    this.publish({ kind: 'unavailable', ...refused(result.error) });
  }
  pair = (bootstrapToken: string) => {
    if (this.state.kind !== 'unpaired') return;
    const epoch = this.begin({ kind: 'pairing', message: 'Checking the token' });
    if (!this.current(epoch)) return;
    const pending = this.client(epoch, { 'X-Beetle-Pair': '1' }).pairBrowserSession({
      body: { bootstrapToken },
      signal: epoch.abort.signal,
    });
    void this.finishPair(epoch, pending);
  };
  private async finishPair(epoch: Epoch, pending: Promise<ApiClientResult<BrowserSession>>) {
    const result = await pending;
    if (!this.current(epoch)) return;
    if (result.ok) {
      await this.accept(epoch, result.value);
      return;
    }
    if (unknownOutcome(result.error)) {
      this.publish({ kind: 'checking', message: `${lostPair} Checking session status…` });
      await this.readSession(epoch, lostPair, false);
      return;
    }
    this.publish({ kind: 'unpaired', screen: 'pairing-failed', message: pairingFailed });
  }
  logout = () => {
    if (this.state.kind !== 'paired') return;
    const csrfToken = this.state.session.csrfToken;
    const epoch = this.begin({
      kind: 'logging-out',
      message: 'Signing out… Unacknowledged changes may have committed; check their outcome before repeating them.',
    });
    if (!this.current(epoch)) return;
    const pending = this.client(epoch, { 'X-Beetle-CSRF': csrfToken }).logoutBrowserSession({
      body: {},
      signal: epoch.abort.signal,
    });
    void this.finishLogout(epoch, pending);
  };
  private async finishLogout(epoch: Epoch, pending: Promise<ApiClientResult<unknown>>) {
    const result = await pending;
    if (!this.current(epoch)) return;
    if ((result.ok || result.error.status === 401) && this.accessMode === 'oidc') {
      await this.signIn(epoch, 'signed-out');
      return;
    }
    if (result.ok || result.error.status === 401) {
      this.publish({
        kind: this.accessMode === 'automatic' ? 'unavailable' : 'unpaired',
        screen: 'signed-out',
        message: signedOut[this.accessMode === 'automatic' ? 'automatic' : 'paired'],
      });
      return;
    }
    this.publish({
      kind: 'unavailable',
      message: `Sign-out could not be confirmed. The session may still be active. Check session status before continuing. Unacknowledged changes may have committed; their outcome is unknown.`,
    });
  }
}

function localExchangeNeeded(error: ApiClientFailure): boolean {
  return error.status === 401 || error.protocol?.code === 'storage_unavailable';
}

/** Presentation only: refusal is distinct from an unreachable service; no retry authority changes. */
function failureScreen(error: ApiClientFailure): SessionScreen {
  return error.status === 403 || error.protocol?.code === 'forbidden' ? 'address-denied' : 'unreachable';
}

/** Board copy for a refused or unanswered session request; only a contract-checked origin is kept. */
function refused(
  error: ApiClientFailure,
  context = '',
): { screen: SessionScreen; message: string; allowedOrigin?: string } {
  const screen = failureScreen(error);
  const copy = screen === 'address-denied' ? addressDenied : unreachable;
  const allowedOrigin = screen === 'address-denied' ? error.protocol?.allowedOrigin : undefined;
  return { screen, message: context ? `${context} ${copy}` : copy, ...(allowedOrigin ? { allowedOrigin } : {}) };
}

function rejectedSession(error: ApiClientFailure, context: string): SessionState {
  if (error.status !== 401) return { kind: 'unavailable', ...refused(error, context) };
  return {
    kind: 'unpaired',
    screen: context ? 'recovery' : undefined,
    message: context ? `${context} Pair this browser with the token printed at service startup. ${restart}` : pairIntro,
  };
}
