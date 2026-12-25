import { isAdmin, roleIn, seesOrganization } from '../../../../domain/access/index.js';
import type { Principal } from '../../../../domain/access/index.js';
import type { NamespaceReader } from '../../../../ports/namespace-reader.js';
import { ApiFault } from '../api-errors.js';

const MAX_ROUNDS = 20;
/**
 * Decision 077: a reader that lists only what the principal may see. Organizations need a role on them or on
 * one of their workspaces; workspaces need a role. Pages stay the underlying pages, filtered, so cursors keep meaning; an empty filtered
 * page reads on until something shows or the list ends (bounded).
 */
export function visibleTo(reader: NamespaceReader, principal: Principal | undefined): NamespaceReader {
  if (!principal) throw new ApiFault('forbidden');
  if (isAdmin(principal)) return reader;
  return {
    get: (key) => reader.get(key),
    async list(query) {
      let cursor = query.cursor;
      let page = await reader.list(query);
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        const items = page.items.filter((item) =>
          query.kind === 'organization'
            ? seesOrganization(principal, item.id)
            : query.kind === 'workspace'
              ? roleIn(principal, item.id) !== undefined
              : true,
        );
        if (items.length > 0 || page.nextCursor === null) return { ...page, items };
        cursor = page.nextCursor;
        page = await reader.list({ ...query, cursor });
      }
      // Rounds ran out: nothing after the last examined page was read, so its cursor resumes exactly there.
      return { ...page, items: [], nextCursor: cursor ?? null };
    },
  };
}
