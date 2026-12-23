import { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { App } from '../../app/App.js';
import { sessionAccess } from '../../app/session.js';
import { Button } from '../../components/Button.js';
import { readAnnouncement, storeAnnouncement } from '../upgrade/announced.js';
import { SessionScreen, sessionAddress } from './SessionScreen.js';
import { BrowserSessionGate } from './session.js';
import { SignIn, signInRedirect } from './SignIn.js';
import type { SessionOptions } from './session.js';
import './session.css';

/** The host provides a Router and a trusted same-origin service URL. */
export function SessionApp(options: SessionOptions) {
  const [gate] = useState(() => new BrowserSessionGate(options));
  const [address] = useState(() => sessionAddress(options.baseUrl, options.autoOpen !== false));
  const [redirect] = useState(() => readSignInRedirect());
  const state = useSyncExternalStore(gate.subscribe, gate.getSnapshot);
  useEffect(() => {
    gate.start();
    return () => gate.stop();
  }, [gate]);
  const upgradeOffline = useUpgradeOffline(state.kind === 'unavailable' && state.screen === 'unreachable');
  if (state.kind === 'paired')
    return (
      <App
        key={state.generation}
        apiClient={state.client}
        inputTransfers={state.transfers}
        session={sessionAccess(state.session, gate.logout, accountLabel(state.session.account))}
      />
    );
  return (
    <SessionScreen state={state} address={address} check={gate.reconnect} upgradeOfflineSince={upgradeOffline}>
      {state.kind === 'sign-in' && (
        <SignIn
          provider={state.provider}
          reason={state.screen ? undefined : redirect.reason}
          returnTo={redirect.returnTo}
        />
      )}
      {state.kind === 'unpaired' && state.screen !== 'signed-out' && state.screen !== 'expired' && (
        <PairForm pair={gate.pair} failed={state.screen === 'pairing-failed'} />
      )}
    </SessionScreen>
  );
}
/**
 * Decision 058: a failed sign-in returns to `/?sign_in=<reason>&return_to=<path>`. The reason is
 * read once and removed from the address, so a reload does not repeat it.
 */
function readSignInRedirect(): ReturnType<typeof signInRedirect> {
  const read = signInRedirect(window.location.search, window.location.pathname);
  const url = new URL(window.location.href);
  if (url.searchParams.has('sign_in') || url.searchParams.has('return_to')) {
    url.searchParams.delete('sign_in');
    url.searchParams.delete('return_to');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }
  return read;
}
function accountLabel(account: { name: string | null; email: string | null } | undefined): string | undefined {
  return account ? (account.name ?? account.email ?? undefined) : undefined;
}
/**
 * Since when Beetle has been offline for an upgrade this tab saw announced, or null. The
 * start is stored, so the ten minutes before "Still offline" survive a reload.
 */
function useUpgradeOffline(unreachable: boolean): number | null {
  const announcement = useMemo(() => {
    const stored = unreachable ? readAnnouncement() : null;
    return stored && { ...stored, offlineSince: stored.offlineSince ?? Date.now() };
  }, [unreachable]);
  useEffect(() => {
    if (announcement) storeAnnouncement(announcement);
  }, [announcement]);
  return announcement?.offlineSince ?? null;
}

function PairForm({ pair, failed }: { pair: (token: string) => void; failed: boolean }) {
  const id = useId();
  const [token, setToken] = useState('');
  return (
    <form
      className="session-form"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        const submitted = token;
        setToken('');
        pair(submitted);
      }}
    >
      <label htmlFor={id}>Pairing token</label>
      <input
        id={id}
        name="bootstrapToken"
        type="password"
        autoComplete="off"
        spellCheck={false}
        required
        minLength={43}
        maxLength={43}
        pattern="[A-Za-z0-9_-]{43}"
        value={token}
        aria-invalid={failed || undefined}
        aria-describedby={failed ? undefined : `${id}-help`}
        onChange={(event) => setToken(event.target.value)}
      />
      <Button variant="primary" type="submit">
        Pair
      </Button>
      {!failed && <small id={`${id}-help`}>Lost it? The token is in Beetle’s startup output.</small>}
    </form>
  );
}
