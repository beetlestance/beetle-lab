import { terminal } from '../terminal.js';
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { Run } from '@beetle/contracts/api';
import { useWriteLocked } from '../../../app/access.js';
import { useApi } from '../../../app/api.js';
import { queryKeys } from '../../../app/queries.js';
import { routes } from '../../../app/routes.js';
import { Status } from '../../../components/Badge.js';
import { Button } from '../../../components/Button.js';
import { runStatus, shortId } from '../../run-results/format.js';
import { RunExportAction } from '../../exports/RunExport.js';
import { PinControl } from './PinControl.js';
import { WriteError } from './WriteError.js';
import { useWrite } from './useWrite.js';
import { ResultDownloads } from './ResultDownloads.js';
import { ResultContext } from './ResultContext.js';
import { ResultCompare } from './ComparePicker.js';
import { SetAsideNotice } from './SetAsideNotice.js';

/** Header of the Run result boards: status, verdict title, summary sentence, actions. */
export function ResultHeader({
  run,
  title,
  sentence,
  readOnly,
  phone,
  onDelete,
  refresh,
  ordinal,
  suiteName,
}: {
  run: Run;
  title: string;
  sentence: string;
  readOnly: boolean;
  phone: boolean;
  ordinal?: number | undefined;
  suiteName?: string | undefined;
  onDelete(): void;
  /** RunDetail's run re-read; available even in read-only history. */
  refresh?: { readonly run: () => void; readonly busy: boolean } | undefined;
}) {
  const status = displayedStatus(run, readOnly);
  const badge = <Status tone={status.tone}>{status.label}</Status>;
  const compactFailed = !phone && !readOnly && run.state === 'finished' && run.outcome === 'failed';
  const refreshButton = refresh && (
    <Button variant="text" size="sm" onClick={refresh.run} disabled={refresh.busy}>
      Refresh run
    </Button>
  );
  const locked = useWriteLocked(run.scope.workspaceId);
  const deleteButton = !readOnly && !locked && (
    <Button variant="text" size="sm" onClick={onDelete}>
      Delete run…
    </Button>
  );
  return (
    <header className="result-head">
      <ResultContext run={run} suiteName={suiteName} ordinal={ordinal} phone={phone} />
      <div className="result-head-main">
        <h1 className="result-title">{title}</h1>
      </div>
      <div className="result-head-side">
        {!compactFailed && (
          <ResultStatusRow badge={badge} phone={phone} refreshButton={refreshButton} deleteButton={deleteButton} />
        )}
        <ResultActions
          run={run}
          readOnly={readOnly}
          phone={phone}
          suiteName={suiteName}
          ordinal={ordinal}
          deleteButton={deleteButton}
          compact={compactFailed ? { badge, refreshButton } : undefined}
        />
      </div>
      {sentence && <p className="result-sentence">{sentence}</p>}
      <SetAsideNotice run={run} readOnly={readOnly} />
    </header>
  );
}

function ResultStatusRow({
  badge,
  phone,
  refreshButton,
  deleteButton,
}: {
  badge: ReactNode;
  phone: boolean;
  refreshButton: ReactNode;
  deleteButton: ReactNode;
}) {
  return (
    <div className="result-row">
      {badge}
      {!phone && refreshButton}
      {phone && (refreshButton || deleteButton) && (
        <MoreActions>
          {refreshButton}
          {deleteButton}
        </MoreActions>
      )}
    </div>
  );
}

function ResultActions({
  run,
  readOnly,
  phone,
  suiteName,
  ordinal,
  deleteButton,
  compact,
}: {
  run: Run;
  readOnly: boolean;
  phone: boolean;
  suiteName: string | undefined;
  ordinal: number | undefined;
  deleteButton: ReactNode;
  compact: { badge: ReactNode; refreshButton: ReactNode } | undefined;
}) {
  const sourceActions = [
    <ResultCompare key="compare" run={run} suiteName={suiteName} />,
    <ResultDownloads key="download" run={run} ordinal={ordinal} />,
  ];
  const again = <RunAgain key="again" run={run} phone={phone} />;
  const directActions = phone ? [...sourceActions, again] : [again, ...sourceActions];
  return (
    <div className="result-actions">
      {readOnly ? (
        <>
          {sourceActions}
          <p className="result-readonly-note">Read-only history: changes are unavailable.</p>
        </>
      ) : (
        <>
          {compact?.badge}
          {compact ? again : directActions}
          <RunExportAction run={run} label={shortId(run.id)} />
          <PinControl run={run} shortLabel={phone} />
          {compact && (
            <MoreActions>
              {sourceActions}
              {compact.refreshButton}
              {deleteButton}
            </MoreActions>
          )}
          {!compact && !phone && deleteButton}
        </>
      )}
    </div>
  );
}

function MoreActions({ children }: { children: ReactNode }) {
  return (
    // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- Escape closes the native disclosure.
    <details
      className="result-other-actions"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return;
        event.preventDefault();
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus();
      }}
    >
      <summary>More actions</summary>
      <div className="result-other-actions-panel">{children}</div>
    </details>
  );
}

/**
 * Retries the run (decision 050): the backend creates a new Run from this run's recorded
 * revision, profile, budget, policy and settings snapshot, then this view opens it.
 */
function RunAgain({ run, phone }: { run: Run; phone: boolean }) {
  const api = useApi();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { organizationId, workspaceId } = run.scope;
  const write = useWrite(`${organizationId}/${workspaceId}/${run.id}/again`);
  const locked = useWriteLocked(workspaceId);
  if (!terminal(run) || locked) return null;
  function start() {
    const body = { scope: run.scope, requestId: crypto.randomUUID() };
    write.start(
      (signal) => api.retryRun({ params: { organizationId, workspaceId, runId: run.id }, body, signal }),
      (created) => {
        void client.invalidateQueries({ queryKey: queryKeys.runs(organizationId, workspaceId) });
        void navigate(routes.run(organizationId, workspaceId, created.id));
      },
    );
  }
  return (
    <span className="result-action">
      <Button
        variant={phone ? 'secondary' : 'primary'}
        size="sm"
        loading={write.pending}
        loadingLabel="Starting…"
        onClick={start}
      >
        Run again
      </Button>
      <RetryRefusal write={write} />
    </span>
  );
}

/** Why this run cannot run again when the server names a reason; otherwise the generic write error. */
function RetryRefusal({ write }: { write: ReturnType<typeof useWrite> }) {
  const reason = write.error?.failure.protocol?.reason;
  if (reason !== 'cleanup_in_progress' && reason !== 'active')
    return <WriteError write={write} label="Retry the same start" />;
  return (
    <p role="alert" className="result-inline-error">
      {reason === 'active' ? 'This run has not ended yet.' : 'This run is being removed, so it cannot run again.'}
    </p>
  );
}

function displayedStatus(run: Run, readOnly: boolean) {
  const status = runStatus(run);
  return readOnly && !terminal(run) ? { label: `${status.label} at backup`, tone: 'neutral' as const } : status;
}
