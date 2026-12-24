import { useQueries } from '@tanstack/react-query';
import type { SecretSummary, WorkspaceEnvironment, WorkspaceScope } from '@beetle/contracts/api';
import { useApi } from '../../app/api.js';
import { secretsQuery } from '../environments/useEnvironments.js';
import type { Config } from '../suites/draft.js';
import { objects } from '../suite-editor/model.js';
import { entryOf } from './part.js';
import type { PartDraft } from './part.js';

/** What Lab stores for one environment; `items` is undefined until it has been read. */
export type Stored = { items: readonly SecretSummary[] | undefined; failed: boolean };

/** Read only for the environments the suite runs in, and only when it declares a secret. */
export function useStoredSecrets(
  scope: WorkspaceScope,
  config: Config,
  draft: PartDraft,
  items: readonly WorkspaceEnvironment[],
): (environmentId: string) => Stored {
  const api = useApi();
  const needed = objects(config.secrets).length > 0;
  const results = useQueries({
    queries: items.map(({ environment }) => ({
      ...secretsQuery(api, environment, scope),
      enabled: needed && !!entryOf(draft, environment.id),
    })),
  });
  return (environmentId) => {
    const result = results[items.findIndex((item) => item.environment.id === environmentId)];
    return { items: result?.data?.items, failed: !!result?.isError };
  };
}
