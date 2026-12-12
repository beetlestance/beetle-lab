import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Blocker } from './blockers.js';

/** "Blocked": each reason the upgrade cannot go on, with where the administrator resolves it. */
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
          <strong>{blocker.title}</strong>
          <span>{blocker.detail}</span>
          <Link to={blocker.link.to}>{blocker.link.label}</Link>
          {details[blocker.id]}
        </li>
      ))}
    </ul>
  );
}
