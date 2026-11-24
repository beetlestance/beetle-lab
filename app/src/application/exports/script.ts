import { encodeJson } from '@beetle/contracts';
import {
  API_MAXIMUM_JSON_BYTES,
  REVISION_SCRIPT_INLINE_BYTES,
  latestRevisionExportMatches,
  revisionScriptMatches,
  validateApi,
} from '@beetle/contracts/api';
import type { ExportJob, RevisionScript } from '@beetle/contracts/api';
import type { ExportKey, ExportStore } from '../../ports/exports.js';
import { requireRule } from '../../domain/namespaces/index.js';

/** Reads exactly the published bytes of one ready export and verifies their size and SHA-256. */
export type ReadExportScript = (key: ExportKey, artifact: NonNullable<ExportJob['artifact']>) => Promise<Uint8Array>;
/** Escaped JSON can grow a script; keep the whole reply inside the API JSON ceiling. */
const REPLY_HEADROOM = 65536;

function inlineText(bytes: Uint8Array, artifact: NonNullable<ExportJob['artifact']>): string | null {
  requireRule(bytes.byteLength === artifact.bytes, 'conflict');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  return Buffer.byteLength(JSON.stringify(text)) <= API_MAXIMUM_JSON_BYTES - REPLY_HEADROOM ? text : null;
}

/**
 * The newest ready export's script for one revision. Generation happens only in an admitted export
 * job (decision 025), so this never compiles or creates anything; with no ready export, source is null.
 */
export async function getRevisionScript(
  key: ExportKey,
  store: Pick<ExportStore, 'latestReady'>,
  read: ReadExportScript,
): Promise<RevisionScript> {
  const latest = validateApi('LatestRevisionExport', JSON.parse(encodeJson(await store.latestReady(key), 65536)));
  requireRule(latest.ok && latestRevisionExportMatches(latest.value, key.scope, key.id));
  const job = latest.value.job;
  let source: RevisionScript['source'] = null;
  if (job !== null) {
    requireRule(job.state === 'ready' && job.artifact !== null);
    const artifact = job.artifact;
    const script =
      artifact.bytes > REVISION_SCRIPT_INLINE_BYTES
        ? null
        : inlineText(await read({ scope: key.scope, id: job.id }, artifact), artifact);
    source = { exportId: job.id, revisionDigest: job.revisionDigest, madeAt: job.madeAt ?? null, artifact, script };
  }
  const value: RevisionScript = { scope: latest.value.scope, revisionId: latest.value.revisionId, source };
  requireRule(validateApi('RevisionScript', value).ok && revisionScriptMatches(value, key.scope, key.id));
  return value;
}
