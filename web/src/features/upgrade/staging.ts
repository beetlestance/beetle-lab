import type { ApiClient, ApiClientResult, InputRecord, Organization, Workspace } from '@beetle/contracts/api';
import { readResult } from '../../app/api.js';

/** Uploads still in `staging`, grouped by workspace: the ones a draining administrator may discard. */
export interface StagingGroup {
  readonly organization: Organization;
  readonly workspace: Workspace;
  readonly inputs: readonly InputRecord[];
}
export interface StagingUploads {
  readonly groups: readonly StagingGroup[];
  /** True when the walk stopped at its page bound before reading every workspace. */
  readonly truncated: boolean;
}

/** At most this many pages of each list are read (100 items per page). */
export const MAX_PAGES = 10;
const LIMIT = 100;

interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}
type PageRead<T> = (query: { limit: number; cursor?: string }) => Promise<ApiClientResult<Page<T>>>;

/** Every item of a paged list, up to MAX_PAGES pages; `truncated` when more remained. */
async function readAll<T>(read: PageRead<T>): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const reply: Page<T> = await readResult(read(cursor ? { limit: LIMIT, cursor } : { limit: LIMIT }));
    items.push(...reply.items);
    cursor = reply.nextCursor;
    if (!cursor) return { items, truncated: false };
  }
  return { items, truncated: true };
}

/** Walks organizations, their workspaces and each workspace's inputs; keeps the staging uploads. */
export async function readStagingUploads(api: ApiClient, signal: AbortSignal): Promise<StagingUploads> {
  const groups: StagingGroup[] = [];
  const organizations = await readAll((query) => api.listOrganizations({ query, signal }));
  let truncated = organizations.truncated;
  for (const organization of organizations.items) {
    const params = { organizationId: organization.id };
    const workspaces = await readAll((query) => api.listWorkspaces({ params, query, signal }));
    truncated ||= workspaces.truncated;
    for (const workspace of workspaces.items) {
      const scope = { organizationId: organization.id, workspaceId: workspace.id };
      const inputs = await readAll((query) => api.listInputs({ params: scope, query, signal }));
      truncated ||= inputs.truncated;
      const staging = inputs.items.filter((input) => input.state === 'staging');
      if (staging.length > 0) groups.push({ organization, workspace, inputs: staging });
    }
  }
  return { groups, truncated };
}
