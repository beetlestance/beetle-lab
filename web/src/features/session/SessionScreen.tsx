import type { ReactNode } from 'react';
import { Button, buttonClass } from '../../components/Button.js';
import { useSkin } from '../../components/ThemeSwitch.js';
import { OfflineMessage, offlineTitle } from '../upgrade/offline.js';
import { RetryCountdown } from './Retry.js';
import type { SessionState } from './session.js';
import './session.css';

type PendingSession = Exclude<SessionState, { kind: 'paired' }>;
const headings = {
  'signed-out': 'You are signed out',
  expired: 'Your session ended',
  'address-denied': 'Open Beetle from its own address',
  'pairing-failed': 'That token did not work',
  unreachable: 'Beetle is not answering',
  recovery: 'Check your session',
};
function title(state: PendingSession): string {
  if ('screen' in state && state.screen) return headings[state.screen];
  switch (state.kind) {
    case 'unpaired':
      return 'Pair this browser';
    case 'sign-in':
      return 'Sign in to Beetle Lab';
    case 'checking':
      return 'Connecting to Beetle';
    case 'pairing':
      return 'Pairing this browser';
    case 'logging-out':
      return 'Signing out';
    case 'unavailable':
      return 'Beetle is not answering';
  }
}

/** Where this page was opened; loopback hosts are the same machine as the service. */
export interface SessionAddress {
  host: string;
  loopback: boolean;
  /** The gate tries the same-machine exchange before asking for a token. */
  automatic: boolean;
}
export function sessionAddress(baseUrl: string, automatic: boolean): SessionAddress {
  const { host, hostname } = new URL(baseUrl);
  const loopback = hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname);
  return { host, loopback, automatic };
}

function screenOf(state: PendingSession) {
  return 'screen' in state ? state.screen : undefined;
}
const busy = new Set<PendingSession['kind']>(['checking', 'pairing', 'logging-out']);

function Intro({ state, address }: { state: PendingSession; address: SessionAddress }) {
  if (state.kind === 'checking')
    return (
      <p className="session-message">
        {address.loopback && address.automatic
          ? 'This browser is on the same machine as Beetle, so it signs in by itself. No token needed.'
          : 'Beetle is checking whether this browser already has a session.'}
      </p>
    );
  if (screenOf(state) === 'address-denied') return <AddressDenied state={state} address={address} />;
  return null;
}

/** Address not allowed board; the expected address and Open link appear only when the service named it. */
function AddressDenied({ state, address }: { state: PendingSession; address: SessionAddress }) {
  const allowed = 'allowedOrigin' in state ? state.allowedOrigin : undefined;
  return (
    <>
      <p className="session-message" role="alert">
        {state.message} This page was opened at {address.host}.
      </p>
      {allowed && (
        <code className="session-origin" aria-label="Expected address">
          {allowed}
        </code>
      )}
      <small className="session-hint">
        On a remote machine, forward the port over SSH and open the forwarded address.
      </small>
      {allowed && (
        <a className={buttonClass('primary', 'md', 'session-open')} href={allowed}>
          Open {new URL(allowed).host}
        </a>
      )}
    </>
  );
}

function SessionMessage({ state }: { state: PendingSession }) {
  if (screenOf(state) === 'address-denied') return null;
  const pending = busy.has(state.kind);
  return (
    <p
      className={pending ? 'session-message session-pending' : 'session-message'}
      role={state.kind === 'unavailable' ? 'alert' : 'status'}
    >
      {pending && <span className="session-spinner" aria-hidden="true" />}
      {state.message}
    </p>
  );
}

function actionLabel(state: PendingSession): string | null {
  // Sign-in is a link to the provider, not a status check.
  if (state.kind === 'sign-in') return null;
  const screen = screenOf(state);
  // The board's Open link replaces the status check once the service names the address.
  if (screen === 'address-denied' && 'allowedOrigin' in state && state.allowedOrigin) return null;
  if (screen === 'signed-out' || screen === 'expired') return 'Reconnect';
  if (screen === 'unreachable') return 'Try now';
  if (screen === 'recovery') return 'Check session status';
  return state.kind === 'unavailable' ? 'Check session status' : null;
}

/** During an announced upgrade, "not answering" is expected: how long it has been, else null. */
function offlineWait(screen: string | undefined, since: number | null): number | null {
  return screen === 'unreachable' && since !== null ? Date.now() - since : null;
}

/** The board's message, or the upgrade's offline copy, which never claims success. */
function Message({ state, waited }: { state: PendingSession; waited: number | null }) {
  if (waited === null) return <SessionMessage state={state} />;
  return (
    <div role="alert">
      <OfflineMessage waited={waited} className="session-message" />
    </div>
  );
}

/** Shared layout for every session board; only verified gate state chooses a screen. */
export function SessionScreen({
  state,
  address,
  check,
  children,
  upgradeOfflineSince = null,
}: {
  state: PendingSession;
  address: SessionAddress;
  check: () => void;
  children?: ReactNode;
  /** Set when this tab saw an upgrade announced before Beetle stopped answering (`upgrade/announced.ts`). */
  upgradeOfflineSince?: number | null;
}) {
  useSkin();
  const action = actionLabel(state);
  const screen = screenOf(state);
  const waited = offlineWait(screen, upgradeOfflineSince);
  return (
    <main className="session-page" id="main" tabIndex={-1}>
      <div className="session-column">
        <p className="session-brand">Beetle Lab</p>
        <section className="session-panel" aria-labelledby="session-title">
          <h1 id="session-title" className={screen === 'pairing-failed' ? 'session-failed' : undefined}>
            {waited === null ? title(state) : offlineTitle(waited)}
          </h1>
          <Intro state={state} address={address} />
          <Message state={state} waited={waited} />
          {screen === 'unreachable' && <RetryCountdown retry={check} />}
          {children}
          {action && (
            <Button variant={action === 'Check session status' ? 'text' : 'primary'} onClick={check}>
              {action}
            </Button>
          )}
        </section>
        <p className="session-address">
          {address.loopback ? 'Local install' : 'Remote install'} · {address.host}
        </p>
      </div>
    </main>
  );
}
