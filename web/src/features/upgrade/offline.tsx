import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { command } from './model.js';
import { useUpgradeConnection } from './watch.js';

/** Delay before each check while offline: quick at first, then every 30 s. */
export const offlineBackoffMs = [2_000, 4_000, 8_000, 15_000, 30_000] as const;
/** After this long without an answer the banner says "Still offline" and names the host status command. */
export const stillOfflineAfterMs = 10 * 60_000;
export const backoffDelay = (attempt: number) => offlineBackoffMs[Math.min(attempt, offlineBackoffMs.length - 1)]!;

/**
 * While offline for the upgrade, reads the upgrade status with backoff. A reply from a
 * serving backend ends the offline state (the watch sees it) and refreshes what the page
 * shows; nothing here concludes how the upgrade went.
 */
function useOfflinePoll() {
  const api = useApi();
  const client = useQueryClient();
  const [checkedAt, setCheckedAt] = useState(() => Date.now());
  const [checking, setChecking] = useState(false);
  const attempt = useRef(0);
  const check = useCallback(async () => {
    setChecking(true);
    const reply = await api.getUpgradeStatus().catch(() => ({ ok: false as const }));
    setChecking(false);
    setCheckedAt(Date.now());
    if (!reply.ok) return;
    client.setQueryData(queryKeys.upgradeStatus, reply.value);
    void client.refetchQueries({ type: 'active' });
  }, [api, client]);
  useEffect(() => {
    const timer = setTimeout(() => {
      attempt.current += 1;
      void check();
    }, backoffDelay(attempt.current));
    return () => clearTimeout(timer);
  }, [checkedAt, check]);
  return { checkedAt, checking, check };
}

/**
 * "Upgrading": during an announced upgrade a stopped backend is expected, so the shell says
 * Beetle is offline for the upgrade instead of showing the lost-connection banner (the
 * children). After ten minutes it says "Still offline" and names the host status command.
 */
export function UpgradeOffline({ children }: { children: ReactNode }) {
  const { offlineSince } = useUpgradeConnection();
  return offlineSince === null ? <>{children}</> : <OfflineBanner since={offlineSince} />;
}

/** Mounted only while offline, so each spell starts its backoff afresh. */
function OfflineBanner({ since }: { since: number }) {
  const { checkedAt, checking, check } = useOfflinePoll();
  const waited = checkedAt - since;
  const still = waited >= stillOfflineAfterMs;
  return (
    <Banner
      tone={still ? 'warning' : 'info'}
      className="upgrade-offline"
      title={offlineTitle(waited)}
      actions={
        <Button size="sm" disabled={checking} onClick={() => void check()}>
          {checking ? 'Checking…' : 'Check now'}
        </Button>
      }
    >
      <OfflineMessage waited={waited} />
    </Banner>
  );
}

/** The offline title: "Still offline" once Beetle has not answered for ten minutes. */
export function offlineTitle(waited: number): string {
  return waited >= stillOfflineAfterMs ? 'Still offline' : 'Beetle is offline for the upgrade';
}

/** What to do while offline for the upgrade; shared with the session screen after a reload. */
export function OfflineMessage({ waited, className }: { waited: number; className?: string }) {
  if (waited >= stillOfflineAfterMs)
    return (
      <p className={className}>
        Beetle has not answered for {Math.floor(waited / 60_000)} minutes. On the host, run{' '}
        <code>{command('status')}</code> to see which step the upgrade is on.
      </p>
    );
  return (
    <p className={className}>
      The services stopped for the announced upgrade. This page checks again on its own and shows the upgrade status
      once Beetle answers; until then nothing here can say whether the upgrade worked.
    </p>
  );
}
