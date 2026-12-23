import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { Environment, SuiteRevision } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Select } from '../../components/Fields.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { environmentsOf, useWorkspaceEnvironments } from '../environments/useEnvironments.js';
import type { ScriptRevision } from '../exports/prepare.js';

/** The environment of the run the page was opened from, when it was. */
function useRunEnvironment(revision: SuiteRevision, runId: string | null) {
  const api = useApi();
  const { organizationId, workspaceId } = revision.scope;
  const query = useQuery({
    queryKey: queryKeys.run(organizationId, workspaceId, runId ?? ''),
    enabled: !!runId && !!revision.environments,
    queryFn: ({ signal }) => readResult(api.getRun({ params: { organizationId, workspaceId, runId: runId! }, signal })),
  });
  return { id: query.data?.environment?.id, pending: !!runId && !!revision.environments && query.isPending };
}
const listedIn = (revision: SuiteRevision, environments: readonly Environment[]) => {
  const listed = new Set(revision.environments?.environments.map((entry) => entry.environmentId));
  return environments.filter((item) => listed.has(item.id));
};
/** The one asked for, or the only one. */
function chosenId(choices: readonly Environment[], asked: string | null | undefined): string {
  const wanted = asked ?? (choices.length === 1 ? choices[0]!.id : '');
  return choices.some((item) => item.id === wanted) ? wanted : '';
}
/**
 * A suite with environments has one script for each, named in the address (`?environment=`). Nothing is chosen for
 * the reader among several.
 */
export function ScriptEnvironment({
  revision,
  children,
}: {
  revision: SuiteRevision;
  children: (revision: ScriptRevision) => ReactNode;
}) {
  const [search, setSearch] = useSearchParams();
  const environments = useWorkspaceEnvironments(revision.scope);
  const run = useRunEnvironment(revision, search.get('run'));
  if (!revision.environments) return <>{children(revision)}</>;
  if (environments.isPending || run.pending) return <LoadingState label="Reading environments…" />;
  const choices = listedIn(revision, environmentsOf(environments.data?.items));
  const id = chosenId(choices, search.get('environment') ?? run.id);
  const select = (
    <Select
      className="script-environment"
      label="Script for environment"
      value={id}
      placeholder="Choose an environment"
      onChange={(event) => {
        const next = new URLSearchParams(search);
        next.set('environment', event.target.value);
        setSearch(next, { replace: true });
      }}
    >
      {choices.map((item) => (
        <option key={item.id} value={item.id}>
          {item.name}
        </option>
      ))}
    </Select>
  );
  return (
    <>
      {select}
      {id ? (
        children({ ...revision, environmentId: id })
      ) : (
        <EmptyState title="Choose an environment" compact>
          This suite has a script for each environment it runs in.
        </EmptyState>
      )}
    </>
  );
}
