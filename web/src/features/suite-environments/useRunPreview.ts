import { useQuery } from '@tanstack/react-query';
import type { CreateRunRequest, PreviewRunRequest, WorkspaceScope } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';

/** What a start of this saved revision in this environment would run, and what stops it. */
export function useRunPreview(
  scope: WorkspaceScope,
  revisionId: string | null,
  environmentId: string | null,
  runOn?: CreateRunRequest['runOn'],
  sized: Pick<PreviewRunRequest, 'budget' | 'recordings'> = {},
) {
  const api = useApi();
  const { organizationId, workspaceId } = scope;
  return useQuery({
    queryKey: queryKeys.runPreview(
      organizationId,
      workspaceId,
      revisionId ?? '',
      environmentId ?? '',
      JSON.stringify([runOn ?? null, sized]),
    ),
    enabled: !!revisionId && !!environmentId,
    // The environment can change at any time; a start is checked against what is shown.
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ signal }) =>
      readResult(
        api.previewRun({
          params: { organizationId, workspaceId },
          body: {
            ...{ scope, revisionId: revisionId!, environmentId: environmentId!, ...sized },
            ...(runOn ? { runOn } : {}),
          },
          signal,
        }),
      ),
  });
}
