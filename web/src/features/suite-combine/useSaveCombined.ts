import { useRef } from 'react';
import type { CombineProposal, SuiteCombination, SuiteRevision } from '@beetle/contracts/api';
import { useApi } from '../../app/api.js';
import { useWrite } from '../suites/useWrite.js';

/** One attempt: the same identifiers replay it, and `name` null saves to the first suite. */
export type Save = { name: string | null; createId: string; saveId: string };

/**
 * The ordinary operations: a revision of the first suite at the version the differences were read at, so that an edit
 * made since is a conflict, or a new suite and its first revision.
 */
export function useSaveCombined(
  combination: SuiteCombination,
  proposal: CombineProposal,
  saved: (suiteId: string) => Promise<unknown>,
) {
  const api = useApi();
  const { scope } = combination;
  const params = { organizationId: scope.organizationId, workspaceId: scope.workspaceId };
  const base = combination.sources[0]!;
  const target = useRef(base.suiteId);
  const message = `Combined from ${combination.sources.map((source) => source.suiteName).join(', ')}`;
  return useWrite<Save, SuiteRevision>(
    async (body, signal) => {
      let suite = { id: base.suiteId, version: base.suiteVersion };
      if (body.name !== null) {
        const request = { scope, requestId: body.createId, name: body.name, folderId: base.folderId };
        const created = await api.createSuite({ params, body: request, signal });
        if (!created.ok) return created;
        suite = created.value;
      }
      target.current = suite.id;
      return api.createSuiteRevision({
        params: { ...params, suiteId: suite.id },
        body: {
          scope,
          requestId: body.saveId,
          expectedVersion: suite.version,
          message: message.slice(0, 280),
          ...proposal,
        },
        signal,
      });
    },
    () => saved(target.current),
  );
}
