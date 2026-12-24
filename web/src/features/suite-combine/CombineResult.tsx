import { useQuery } from '@tanstack/react-query';
import type { CombineSuitesRequest, Environment, SuiteCombination, WorkspaceScope } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { QueryState } from '../../components/QueryState.js';
import { LoadingState } from '../../components/States.js';
import { Differences } from './Differences.js';
import { SaveCombined } from './SaveCombined.js';

function Said({
  tone,
  title,
  items,
}: {
  tone: 'danger' | 'warning';
  title: string;
  items: SuiteCombination['problems'];
}) {
  if (!items.length) return null;
  return (
    <Banner tone={tone} title={title}>
      <ul className="combine-list">
        {items.map((item) => (
          <li key={`${item.code} ${item.path} ${item.message}`}>{item.message}</li>
        ))}
      </ul>
    </Banner>
  );
}
export function CombineResult({
  scope,
  sources,
  environments,
}: {
  scope: WorkspaceScope;
  sources: CombineSuitesRequest['sources'];
  environments: readonly Environment[];
}) {
  const api = useApi();
  const { organizationId, workspaceId } = scope;
  const query = useQuery({
    queryKey: [...queryKeys.suites(organizationId, workspaceId), 'combine', sources],
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) =>
      readResult(api.combineSuites({ params: { organizationId, workspaceId }, body: { scope, sources }, signal })),
  });
  const name = (id: string) => environments.find((item) => item.id === id)?.name ?? id;
  return (
    <QueryState query={query} loading={<LoadingState label="Comparing the suites…" />}>
      {(combination) => (
        <>
          <Said tone="danger" title="These suites cannot be combined yet" items={combination.problems} />
          <Said tone="warning" title="Read before saving" items={combination.warnings} />
          <Differences combination={combination} name={name} />
          {combination.proposal && (
            <SaveCombined
              key={JSON.stringify(sources)}
              combination={combination}
              proposal={combination.proposal}
              recombine={() => query.refetch()}
            />
          )}
        </>
      )}
    </QueryState>
  );
}
