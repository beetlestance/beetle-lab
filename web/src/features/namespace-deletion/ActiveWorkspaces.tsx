import type { NamespaceBlockers } from '@beetle/contracts/api';
import { plural } from '../workspace-overview/format.js';

type Workspaces = NonNullable<NamespaceBlockers['workspaces']>;

/** The active workspaces Beetle's `active` refusal names, each with the suite and run totals it reported. */
export function ActiveWorkspaces({ workspaces }: { workspaces: Workspaces | undefined }) {
  if (!workspaces) return <p className="deletion-muted">Beetle could not list the active workspaces.</p>;
  const { total, items } = workspaces;
  return (
    <div tabIndex={-1} ref={focusActiveWorkspaces}>
      {items.length > 0 ? (
        <>
          <ul className="retirement-blockers" aria-label="Active workspaces">
            {items.map((workspace) => (
              <li key={workspace.id}>
                <span>{workspace.name}</span>
                <span className="retirement-blocker-counts">
                  {plural(workspace.suites, 'suite')}, {plural(workspace.runs, 'run')}
                </span>
              </li>
            ))}
          </ul>
          {total > items.length && (
            <p>
              {plural(total - items.length, 'more active workspace')} {total - items.length === 1 ? 'is' : 'are'} listed
              in Workspaces.
            </p>
          )}
        </>
      ) : (
        <p>No active workspaces were returned by the latest check. Close this message and try again.</p>
      )}
    </div>
  );
}

function focusActiveWorkspaces(list: HTMLDivElement | null) {
  list?.focus();
}
