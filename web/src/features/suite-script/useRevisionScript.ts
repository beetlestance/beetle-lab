import { useQuery } from '@tanstack/react-query';
import type { RevisionScript, SuiteRevision } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { environmentQuery } from '../exports/prepare.js';
import type { ScriptRevision } from '../exports/prepare.js';

export type EarlierScript = { source: NonNullable<RevisionScript['source']>; text: string | null };

async function sha256(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Inline text is shown only after it matches the published SHA-256 and this exact revision digest. */
async function verified(reply: RevisionScript, revision: SuiteRevision): Promise<EarlierScript | null> {
  const source = reply.source;
  if (!source) return null;
  if (source.revisionDigest !== revision.digest) throw new Error('The script export does not match this revision.');
  if (source.script !== null && (await sha256(source.script)) !== source.artifact.sha256)
    throw new Error('The script did not match its SHA-256.');
  return { source, text: source.script };
}

/**
 * The newest ready script of this revision from the read-only script read. Used only while the
 * latest export is not ready, so a failed or running newer attempt does not hide an older script.
 */
export function useRevisionScript(revision: ScriptRevision, enabled: boolean) {
  const api = useApi();
  const { organizationId, workspaceId } = revision.scope;
  return useQuery({
    queryKey: [
      ...queryKeys.revisionScript(organizationId, workspaceId, revision.id, revision.environmentId),
      revision.digest,
    ],
    enabled,
    retry: false,
    queryFn: async ({ signal }) =>
      verified(
        await readResult(
          api.getRevisionScript({
            params: { organizationId, workspaceId, revisionId: revision.id },
            query: environmentQuery(revision),
            signal,
          }),
        ),
        revision,
      ),
  });
}
