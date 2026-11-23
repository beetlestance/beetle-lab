import { useEffect, useState } from 'react';

/** Seconds between background session checks on "Beetle is not answering". */
export const RETRY_SECONDS = 15;

const clock = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/**
 * The only background retry in the session gate: one session check after RETRY_SECONDS.
 * Mounting starts the countdown; any state change unmounts it and clears its timers.
 */
export function RetryCountdown({ retry }: { retry: () => void }) {
  const [lastTried] = useState(() => Date.now());
  const [now, setNow] = useState(lastTried);
  useEffect(() => {
    const due = setTimeout(retry, RETRY_SECONDS * 1000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearTimeout(due);
      clearInterval(tick);
    };
  }, [retry]);
  const left = Math.max(1, RETRY_SECONDS - Math.floor((now - lastTried) / 1000));
  return (
    <p className="session-message session-pending">
      <span className="session-spinner" aria-hidden="true" />
      Checking again in {left} s · last tried {clock.format(lastTried)}
    </p>
  );
}
