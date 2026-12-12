import type { ReactNode } from 'react';
import type { CheckView } from '../release-notice/index.js';
import { checksEnabled, releaseNotesUrl } from '../release-notice/index.js';

const clockFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
/** "23:15" today, otherwise "6 Nov, 09:10", in the viewer's time zone. */
export function checkedTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  const today = new Date(now).toDateString() === date.toDateString();
  return today ? clockFormat.format(date) : `${dayFormat.format(date)}, ${clockFormat.format(date)}`;
}

function External({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

type Tone = 'quiet' | 'success' | 'warning' | 'error' | 'info';
function Result({ tone, lead, children }: { tone: Tone; lead?: string; children: ReactNode }) {
  return (
    <span className={`upgrade-check-status upgrade-check-status-${tone}`}>
      {lead && <strong className="upgrade-check-lead">{lead}</strong>} {children}
    </span>
  );
}

/** The result line and next step for one check view. */
function CheckResult({ view, installed }: { view: CheckView; installed: string | null }) {
  switch (view.kind) {
    case 'none':
      return (
        <Result tone="quiet">
          {checksEnabled()
            ? 'Not checked yet in this browser.'
            : 'Not checked: the daily check is off in this browser.'}
        </Result>
      );
    case 'development':
      return (
        <Result tone="info" lead="Development build:">
          {view.latest} is the latest release (checked {checkedTime(view.checkedAt)}).
        </Result>
      );
    case 'current':
      return (
        <Result tone="success" lead="Up to date:">
          {view.latest} is the latest release (checked {checkedTime(view.checkedAt)}).
        </Result>
      );
    case 'failed':
      return <FailedResult view={view} />;
    case 'available':
      return <AvailableResult view={view} installed={installed} />;
  }
}

function FailedResult({ view }: { view: Extract<CheckView, { kind: 'failed' }> }) {
  const known = view.known ? `, when ${view.known} was the latest release` : '';
  return (
    <Result tone="error" lead="Couldn’t reach GitHub">
      (tried {checkedTime(view.checkedAt)}).{' '}
      {view.succeededAt === null
        ? 'No check has succeeded in this browser yet.'
        : `Last successful check: ${checkedTime(view.succeededAt)}${known}.`}
    </Result>
  );
}

/** A newer release. Which versions it upgrades from is in its release notes; the UI assumes no path. */
function AvailableResult({
  view,
  installed,
}: {
  view: Extract<CheckView, { kind: 'available' }>;
  installed: string | null;
}) {
  const { latest } = view;
  return (
    <>
      <Result tone="warning" lead={`${latest} is available`}>
        (checked {checkedTime(view.checkedAt)}) · <External href={releaseNotesUrl(latest)}>Release notes</External>
      </Result>
      <span className="upgrade-check-next">
        Upgrading from {installed} is one step; see the release notes for the oldest version it upgrades from. Prepare
        upgrade drains this installation, then the host commands install {latest}.
      </span>
    </>
  );
}

/**
 * The on-demand release check under the version line: the result (a polite live region) and
 * the privacy hint. Never blocks Prepare; that path stays below whatever this says.
 */
export function ReleaseCheck({
  view,
  installed,
  checking,
}: {
  view: CheckView;
  installed: string | null;
  checking: boolean;
}) {
  return (
    <div className="upgrade-check">
      <p className="upgrade-check-result" role="status">
        {checking ? (
          <Result tone="quiet">Checking GitHub for the latest release…</Result>
        ) : (
          <CheckResult view={view} installed={installed} />
        )}
      </p>
      <p className="upgrade-check-hint">
        Check for upgrade asks GitHub (api.github.com) for the latest release now, even when Check for updates below is
        off. Nothing about this installation is sent.
      </p>
    </div>
  );
}
