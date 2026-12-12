import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Blocker } from './blockers.js';

/** Up to this many reasons start expanded; more start collapsed so the panel stays short. */
export const EXPANDED_MAX = 2;

/**
 * "Blocked": each reason the upgrade cannot go on as a disclosure row (count and label),
 * with its explanation, where the administrator resolves it, and any per-item list.
 */
export function BlockerList({
  blockers,
  details = {},
}: {
  blockers: readonly Blocker[];
  /** What to show under a reason, where it can be acted on in place (the staging uploads). */
  details?: Partial<Record<Blocker['id'], ReactNode>>;
}) {
  if (blockers.length === 0) return null;
  return (
    <ul className="upgrade-blockers" aria-label="What blocks the upgrade">
      {blockers.map((blocker) => (
        <li key={blocker.id} data-kind={blocker.kind}>
          <details open={blockers.length <= EXPANDED_MAX}>
            <summary>{blocker.title}</summary>
            <div className="upgrade-blocker-body">
              <p>{blocker.detail}</p>
              <Link to={blocker.link.to}>{blocker.link.label}</Link>
              {details[blocker.id]}
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}
