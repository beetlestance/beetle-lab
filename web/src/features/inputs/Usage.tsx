import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { InputParams, InputUsagePage } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { plural } from './format.js';

/**
 * Usage lookup: which saved suite revisions pin this input. One page of ten at a
 * time through `listInputUsage`; read only when the record reports usage.
 */
export function InputUsage({ params, count }: { params: InputParams; count: number }) {
  const api = useApi();
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const query = useQuery({
    queryKey: [...queryKeys.input(params.organizationId, params.workspaceId, params.inputId), 'usage', cursor ?? ''],
    gcTime: 0,
    queryFn: ({ signal }) =>
      readResult(api.listInputUsage({ params, query: { limit: 10, ...(cursor ? { cursor } : {}) }, signal })),
  });
  return (
    <section className="input-usage" aria-label="Used by">
      <h3>Used by {plural(count, 'saved revision')}</h3>
      <QueryState query={query}>
        {(data) => (
          <>
            <UsageTable items={data.items} />
            <div className="actions">
              {cursors.length > 0 && (
                <Button size="sm" variant="text" onClick={() => setCursors(cursors.slice(0, -1))}>
                  Previous revisions
                </Button>
              )}
              {data.nextCursor && (
                <Button size="sm" variant="text" onClick={() => setCursors([...cursors, data.nextCursor!].slice(-20))}>
                  More revisions
                </Button>
              )}
            </div>
          </>
        )}
      </QueryState>
      <p className="input-usage-note">
        While any revision pins it, it can&apos;t be deleted. Old revisions keep their pin even after the suite moves
        on, so a past run can always be repeated exactly.
      </p>
    </section>
  );
}

type Dependency = InputUsagePage['items'][number];

/**
 * One row per suite on this page: the revisions that pin the file and whether the suite's current
 * revision is one of them. The API does not say which revision is current when it is not listed.
 */
function UsageTable({ items }: { items: readonly Dependency[] }) {
  const suites = new Map<string, { name: string; ordinals: number[]; current: boolean }>();
  for (const item of items) {
    const entry = suites.get(item.suiteId.toLowerCase()) ?? { name: item.suiteName, ordinals: [], current: false };
    entry.ordinals.push(item.ordinal);
    entry.current ||= item.current;
    suites.set(item.suiteId.toLowerCase(), entry);
  }
  return (
    <table className="input-usage-table">
      <thead>
        <tr>
          <th scope="col">Suite</th>
          <th scope="col">Revisions that pin it</th>
          <th scope="col">Current revision</th>
        </tr>
      </thead>
      <tbody>
        {[...suites.entries()].map(([id, entry]) => (
          <tr key={id}>
            <th scope="row">{entry.name}</th>
            <td>
              {[...entry.ordinals]
                .sort((a, b) => a - b)
                .map((ordinal) => `rev ${ordinal}`)
                .join(', ')}
            </td>
            <td>{entry.current ? 'yes' : 'no'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
