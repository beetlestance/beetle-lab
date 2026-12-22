import { useQuery } from '@tanstack/react-query';
import type { InputRecord } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Status } from '../../components/Badge.js';
import { addedDate, formatBytes, inputStatus, plural } from './format.js';

/** Where the file sits: the workspace root needs no read; other folders come from one bounded folder page. */
export interface FolderContext {
  readonly workspaceName: string;
  readonly rootFolderId: string;
}

/** "Inputs / Detail" File panel: the board's facts, plus lifecycle rows a board state does not show. */
export function InputMetadata({ input, folder }: { input: InputRecord; folder?: FolderContext | undefined }) {
  const status = inputStatus(input);
  const added = addedDate(input);
  const shape = [
    typeof input.rowCount === 'number' ? plural(input.rowCount, 'row') : undefined,
    typeof input.columnCount === 'number' ? plural(input.columnCount, 'column') : undefined,
  ].filter(Boolean);
  return (
    <dl className="input-metadata">
      <dt>State</dt>
      <dd>
        <Status tone={status.tone}>{status.label}</Status>
      </dd>
      <dt>Size</dt>
      <dd className="number">{formatBytes(input.bytes)}</dd>
      {shape.length > 0 && (
        <>
          <dt>Rows and columns</dt>
          <dd className="number">{shape.join(' · ')}</dd>
        </>
      )}
      {added && (
        <>
          <dt>Added</dt>
          <dd>{added}</dd>
        </>
      )}
      <dt>Added by</dt>
      <dd>{input.createdBy ?? 'Administrator'}</dd>
      {folder && <FolderRow input={input} folder={folder} />}
      <UploadProgress input={input} />
      {/* Not on the board; the version is what a deletion intent freezes, so the read it came from stays visible. */}
      <dt>Version</dt>
      <dd className="number">{input.version}</dd>
      <dt>SHA-256</dt>
      <dd className="number" title={input.sha256}>
        <span aria-hidden="true">
          {input.sha256.slice(0, 6)}…{input.sha256.slice(-4)}
        </span>
        <span className="sr-only">{input.sha256}</span>
      </dd>
      <LifecycleRows input={input} />
    </dl>
  );
}

function FolderRow({ input, folder }: { input: InputRecord; folder: FolderContext }) {
  const api = useApi();
  const { organizationId, workspaceId } = input.scope;
  const nested = input.folderId !== folder.rootFolderId;
  const query = useQuery({
    queryKey: [...queryKeys.folders(organizationId, workspaceId), 'input-names'],
    enabled: nested,
    queryFn: ({ signal }) =>
      readResult(api.listFolders({ params: { organizationId, workspaceId }, query: { limit: 100 }, signal })),
  });
  const match = query.data?.items.find((item) => item.id.toLowerCase() === input.folderId.toLowerCase());
  let path: readonly string[] | undefined = [];
  if (nested) path = match ? (match.displayPath.length ? match.displayPath : [match.name]) : undefined;
  // A folder outside the first page stays unnamed rather than guessed.
  if (!path) return null;
  return (
    <>
      <dt>Folder</dt>
      <dd>{[folder.workspaceName, ...path].join(' / ')}</dd>
    </>
  );
}

/** Upload progress only describes a file that still exists and has not received every byte. */
function UploadProgress({ input }: { input: InputRecord }) {
  if ((input.state !== 'staging' && input.state !== 'failed') || input.offset >= input.bytes) return null;
  return (
    <>
      <dt>Committed progress</dt>
      <dd>
        <progress aria-label="Committed input bytes" max={input.bytes || 1} value={input.offset} />
        <span className="number">
          {' '}
          {input.offset} / {input.bytes} bytes
        </span>
      </dd>
    </>
  );
}

const reasonText = {
  custody_missing: 'Stored input bytes are missing.',
  integrity: 'Input integrity verification failed.',
  io: 'Storage cleanup or access failed.',
  unverified_legacy: 'Legacy input bytes have not been verified.',
} as const;

function LifecycleRows({ input }: { input: InputRecord }) {
  return (
    <>
      {input.reason && (
        <>
          <dt>Failure reason</dt>
          <dd>{reasonText[input.reason]}</dd>
        </>
      )}
      {input.state === 'deleting' && (
        <>
          <dt>Cleanup</dt>
          <dd>Deleting. Storage release is not yet confirmed.</dd>
        </>
      )}
      {input.state === 'deleted' && (
        <>
          <dt>Cleanup</dt>
          <dd>Deleted. The backend has confirmed absence.</dd>
        </>
      )}
    </>
  );
}
