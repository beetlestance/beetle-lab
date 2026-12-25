import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { AuditEntry } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { Table, Td } from '../../components/Table.js';
import { AuditFilters, NO_FILTER } from './AuditFilters.js';
import type { AuditFilter } from './AuditFilters.js';
import { when } from './format.js';
import { auditDays } from '../settings/model.js';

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
  const [filter, setFilter] = useState<AuditFilter>(NO_FILTER);
  const chosen = Object.fromEntries(Object.entries(filter).filter(([, value]) => value !== ''));
  const query = useInfiniteQuery({
    queryKey: [...queryKeys.auditLog, filter],
    queryFn: ({ signal, pageParam }) =>
      readResult(
        api.listAuditLog({ query: { limit: 50, ...chosen, ...(pageParam ? { cursor: pageParam } : {}) }, signal }),
      ),
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  return (
    <div className="access-view">
      <KeptFor />
      <AuditFilters value={filter} onChange={setFilter} />
      <QueryState query={query} loading={<LoadingState variant="table" rows={5} label="Loading the audit log…" />}>
        {({ pages }) => {
          const items = pages.flatMap((page) => page.items);
          if (items.length === 0)
            return (
              <EmptyState compact title={Object.keys(chosen).length ? 'Nothing matches' : 'Nothing recorded yet'}>
                {Object.keys(chosen).length
                  ? 'No entry matches these filters.'
                  : 'Sign-ins, role changes, grants, tokens and changes appear here.'}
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

/** Decision 101: how far back the list goes, and where to change it. */
function KeptFor() {
  const api = useApi();
  const settings = useQuery({
    queryKey: queryKeys.installationSettings,
    queryFn: ({ signal }) => readResult(api.getInstallationSettings({ signal })),
  });
  if (!settings.data) return null;
  return (
    <p className="access-note">
      Entries are kept for {auditDays(settings.data.values).toLocaleString()} days, then removed for good. Change it
      under <Link to={routes.settings}>Run limits</Link>.
    </p>
  );
}

function AuditRow({ entry }: { entry: AuditEntry }) {
  const who = entry.actorName ?? (entry.actorKind === 'system' ? 'Beetle Lab' : (entry.actorId ?? 'Unknown'));
  return (
    <tr>
      <th scope="row">{when(entry.at)}</th>
      <Td data-label="Who">
        <span title={entry.actorId ?? undefined}>{who}</span>
        <small className="access-sub" title={entry.tokenId ?? undefined}>
          {viaLabel[entry.via]}
          {entry.tokenName ? `: ${entry.tokenName}` : ''}
        </small>
      </Td>
      <Td data-label="Action">{entry.action}</Td>
      <Td data-label="Target">
        <Named name={entry.targetName} id={entry.targetId} kind={entry.targetKind} />
      </Td>
      <Td data-label="Workspace">
        <Named name={entry.workspaceName} id={entry.workspaceId} />
      </Td>
      <Td data-label="Detail" muted>
        {entry.detail ?? '—'}
      </Td>
    </tr>
  );
}

/** The current name with the id as its tooltip; a deleted entity is shown by its id alone. */
function Named({ name, id, kind }: { name: string | null; id: string | null; kind?: string | null }) {
  if (name) return <span title={id ?? undefined}>{name}</span>;
  if (id) return <span className="access-identity">{[kind, id].filter(Boolean).join(' ')}</span>;
  return <>—</>;
}
