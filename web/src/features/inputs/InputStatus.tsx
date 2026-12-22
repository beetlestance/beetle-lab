import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { UseQueryResult } from '@tanstack/react-query';
import type { InputParams, InputRecord } from '@beetle/contracts/api';
import { ApiFailure, readResult, useApi } from '../../app/api.js';
import { useWriteLocked } from '../../app/access.js';
import { queryKeys } from '../../app/queries.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { DeletionDialog, DeletionRefusal } from './DeletionDialog.js';
import { InputUsage } from './Usage.js';
import { InputMetadata } from './Metadata.js';
import { RenameInputAction } from './RenameInput.js';
import type { FolderContext } from './Metadata.js';
import { useDeletion } from './useDeletion.js';

export function InputStatus({
  params,
  workspaceName,
  rootFolderId,
  close,
  ...actions
}: {
  params: InputParams;
  workspaceName?: string;
  /** With the workspace name, lets the File panel name the input's folder. */
  rootFolderId?: string;
  close: () => void;
  renderActions?: (record: InputRecord) => ReactNode;
}) {
  const api = useApi();
  const client = useQueryClient();
  const key = queryKeys.input(params.organizationId, params.workspaceId, params.inputId);
  const identity = JSON.stringify(key);
  const readEpoch = useRef(0);
  const [actionRecord, setActionRecord] = useState<InputRecord | null>(null);
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const epoch = readEpoch.current;
      const record = await readResult(api.getInput({ params, signal }));
      if (!signal.aborted && epoch === readEpoch.current) setActionRecord(record);
      return record;
    },
  });
  const refresh = async () => {
    await query.refetch();
    await client.invalidateQueries({
      queryKey: [...queryKeys.inputs(params.organizationId, params.workspaceId), 'pages'],
    });
  };
  const deletion = useDeletion(params, refresh, () => {
    readEpoch.current++;
    setActionRecord(null);
  });
  useEffect(
    () => () => {
      const prefix = JSON.parse(identity) as string[];
      void client.cancelQueries({ queryKey: prefix });
      client.removeQueries({ queryKey: prefix });
    },
    [client, identity],
  );
  const deleted = query.data?.state === 'deleted';
  const input = query.data;
  return (
    <section className="input-status" aria-label="Current input status">
      <DetailHeading workspaceName={workspaceName} input={input} />
      <DetailActions
        query={query}
        record={actionRecord}
        deletion={deletion}
        close={close}
        rename={<RenameInputAction params={params} input={input} disabled={query.isFetching} refresh={refresh} />}
        {...actions}
      />
      <div className="input-detail-grid">
        <StatusRead
          query={query}
          folder={workspaceName && rootFolderId ? { workspaceName, rootFolderId } : undefined}
        />
        {input && !!input.usedByCount && <InputUsage params={params} count={input.usedByCount} />}
      </div>
      <DeletionStatus deletion={deletion} deleted={deleted} />
      <DeletionDialog deletion={deletion} record={input} />
    </section>
  );
}

function DetailHeading({
  workspaceName,
  input,
}: {
  workspaceName: string | undefined;
  input: InputRecord | undefined;
}) {
  const Heading = workspaceName ? 'h1' : 'h2';
  return (
    <>
      {workspaceName && <p className="input-breadcrumb">{workspaceName} / Inputs</p>}
      <header className="input-detail-heading">
        <Heading>{input?.name ?? 'Current input status'}</Heading>
        {input?.state === 'published' && (
          <p>
            Published input. Its bytes never change; suites pin it by fingerprint, so every run reads exactly this file.
          </p>
        )}
      </header>
    </>
  );
}

function DetailActions({
  query,
  record,
  deletion,
  close,
  rename,
  renderActions,
}: {
  query: UseQueryResult<InputRecord>;
  record: InputRecord | null;
  deletion: ReturnType<typeof useDeletion>;
  close: () => void;
  rename: ReactNode;
  renderActions?: (record: InputRecord) => ReactNode;
}) {
  const pending = deletion.phase === 'pending';
  return (
    <div className="input-detail-actions">
      <CurrentActions query={query} record={record} pending={pending} {...(renderActions ? { renderActions } : {})} />
      {deletion.phase === 'idle' && rename}
      <DeleteInputAction query={query} deletion={deletion} />
      <Button size="sm" variant="text" disabled={query.isFetching} onClick={() => void query.refetch()}>
        Refresh current status
      </Button>
      <Button
        size="sm"
        variant="text"
        disabled={pending || (deletion.locked && query.data?.state !== 'deleted')}
        onClick={close}
      >
        Close current status
      </Button>
    </div>
  );
}

function CurrentActions({
  query,
  record,
  pending,
  renderActions,
}: {
  query: UseQueryResult<InputRecord>;
  record: InputRecord | null;
  pending: boolean;
  renderActions?: (record: InputRecord) => ReactNode;
}) {
  if (pending || !query.isSuccess || query.isFetching || !record || !renderActions) return null;
  return (
    <div className="actions" key={record.id}>
      {renderActions(record)}
    </div>
  );
}

function DeleteInputAction({
  query,
  deletion,
}: {
  query: UseQueryResult<InputRecord>;
  deletion: ReturnType<typeof useDeletion>;
}) {
  const locked = useWriteLocked();
  const input = query.data;
  if (!input || deletion.phase !== 'idle') return null;
  const blocked =
    locked || query.isFetching || query.isError || input.state === 'deleted' || input.state === 'deleting';
  return (
    <Button variant="danger" size="sm" disabled={blocked} onClick={() => deletion.prepare(input)}>
      Delete input
    </Button>
  );
}

function StatusRead({ query, folder }: { query: UseQueryResult<InputRecord>; folder: FolderContext | undefined }) {
  if (query.data === undefined) return <QueryState query={query}>{() => null}</QueryState>;
  return (
    <section className="input-detail-file" aria-label="File">
      <h2>File</h2>
      {query.isError && (
        <p role="alert" className="banner banner-danger">
          {query.error instanceof ApiFailure ? query.error.message : 'Could not refresh current status.'} Showing the
          last read status.
        </p>
      )}
      <InputMetadata input={query.data} folder={folder} />
    </section>
  );
}

function DeletionStatus({ deletion, deleted }: { deletion: ReturnType<typeof useDeletion>; deleted: boolean }) {
  const { phase, failure } = deletion;
  if (phase === 'idle' || phase === 'confirm' || phase === 'pending' || phase === 'rejected') return null;
  return (
    <div className="input-deletion">
      {deletion.accepted && (
        <p role="status">Deletion accepted (202). Current status determines whether cleanup has finished.</p>
      )}
      {failure && <DeletionRefusal failure={failure} unknown={phase === 'unknown'} />}
      {!deleted && (
        <div className="actions">
          <Button size="sm" onClick={() => void deletion.submit()}>
            Replay identical deletion
          </Button>
        </div>
      )}
      {deletion.locked && !deleted && (
        <p>Keep this status panel open to retain the deletion request. Refresh status or replay explicitly.</p>
      )}
    </div>
  );
}
