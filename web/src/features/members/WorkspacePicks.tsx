import { useInfiniteQuery } from '@tanstack/react-query';
import type { AccessRole, OrganizationRole } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Button } from '../../components/Button.js';
import { Select } from '../../components/Fields.js';
import { QueryState } from '../../components/QueryState.js';
import { roleLabel, workspaceRoles } from '../access/format.js';
import type { Picks } from './data.js';

/** One role for each workspace of the organization, 100 workspaces at a time. */
export function WorkspacePicks({
  organizationId,
  whole,
  picks,
  onChange,
}: {
  organizationId: string;
  /** The role on the whole organization, which a workspace can only add to. */
  whole: OrganizationRole | null;
  picks: Picks;
  onChange: (picks: Picks) => void;
}) {
  const api = useApi();
  const query = useInfiniteQuery({
    queryKey: [...queryKeys.workspaces(organizationId), 'members'],
    queryFn: ({ signal, pageParam }) =>
      readResult(
        api.listWorkspaces({
          params: { organizationId },
          query: { limit: 100, ...(pageParam ? { cursor: pageParam } : {}) },
          signal,
        }),
      ),
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const none = whole ? `As the organization (${roleLabel[whole]})` : 'No access';
  return (
    <QueryState query={query}>
      {({ pages }) => {
        const items = pages.flatMap((page) => page.items);
        if (items.length === 0) return <p className="access-note">The organization has no workspaces yet.</p>;
        return (
          <>
            <ul className="workspace-picks">
              {items.map((workspace) => (
                <li key={workspace.id}>
                  <span>{workspace.name}</span>
                  <Select
                    label={`Role in ${workspace.name}`}
                    hideLabel
                    value={picks[workspace.id] ?? ''}
                    onChange={(event) => onChange({ ...picks, [workspace.id]: event.target.value as AccessRole | '' })}
                  >
                    <option value="">{none}</option>
                    {workspaceRoles.map((role) => (
                      <option key={role} value={role}>
                        {roleLabel[role]}
                      </option>
                    ))}
                  </Select>
                </li>
              ))}
            </ul>
            {query.hasNextPage && (
              <Button size="sm" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
                Show more
              </Button>
            )}
          </>
        );
      }}
    </QueryState>
  );
}
