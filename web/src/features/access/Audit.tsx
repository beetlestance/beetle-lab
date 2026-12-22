import { useInfiniteQuery } from '@tanstack/react-query';
import type { AuditEntry } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { Table, Td } from '../../components/Table.js';
import { when } from './format.js';

const columns = [
  { key: 'time', label: 'Time' },
  { key: 'who', label: 'Who' },
  { key: 'action', label: 'Action' },
  { key: 'target', label: 'Target' },
  { key: 'workspace', label: 'Workspace' },
  { key: 'detail', label: 'Detail' },
];

const viaLabel = {
  local: 'local profile',
  session: 'browser',
  token: 'personal token',
  idp_token: 'provider token',
} as const;

/** Settings / Installation / Audit: the access log, newest first, 50 at a time. */
export function Audit() {
  const api = useApi();
  const query = useInfiniteQuery({
    queryKey: queryKeys.auditLog,
    queryFn: ({ signal, pageParam }) =>
      readResult(api.listAuditLog({ query: { limit: 50, ...(pageParam ? { cursor: pageParam } : {}) }, signal })),
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  return (
    <div className="access-view">
      <QueryState query={query} loading={<LoadingState variant="table" rows={5} label="Loading the audit log…" />}>
        {({ pages }) => {
          const items = pages.flatMap((page) => page.items);
          if (items.length === 0)
            return (
              <EmptyState compact title="Nothing recorded yet">
                Sign-ins, role changes, grants, tokens and refusals appear here.
              </EmptyState>
            );
          return (
            <>
              <Table caption="Audit log" columns={columns} className="access-table" scrollLabel="Audit log">
                {items.map((entry) => (
                  <AuditRow key={entry.seq} entry={entry} />
                ))}
              </Table>
              {query.hasNextPage && (
                <Button
                  loading={query.isFetchingNextPage}
                  loadingLabel="Loading…"
                  onClick={() => void query.fetchNextPage()}
                >
                  Load more
                </Button>
              )}
            </>
          );
        }}
      </QueryState>
    </div>
  );
}

function AuditRow({ entry }: { entry: AuditEntry }) {
  const who = entry.actorName ?? (entry.actorKind === 'system' ? 'Beetle Lab' : 'Unknown');
  const target = [entry.targetKind, entry.targetId].filter(Boolean).join(' ');
  return (
    <tr>
      <th scope="row">{when(entry.at)}</th>
      <Td data-label="Who">
        {who}
        <small className="access-sub">{viaLabel[entry.via]}</small>
      </Td>
      <Td data-label="Action">{entry.action}</Td>
      <Td data-label="Target" className="access-identity">
        {target || '—'}
      </Td>
      <Td data-label="Workspace" className="access-identity">
        {entry.workspaceId ?? '—'}
      </Td>
      <Td data-label="Detail" muted>
        {entry.detail ?? '—'}
      </Td>
    </tr>
  );
}
