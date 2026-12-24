import type { Run, RunListContext, RunPage } from '@beetle/contracts/api';
import { Link } from 'react-router-dom';
import { routes } from '../../app/routes.js';
import { Badge, Status } from '../../components/Badge.js';
import { Table, Td } from '../../components/Table.js';
import { formatTime, runStatus, startedAt } from '../run-results/format.js';
import { agentLabel } from './comparison/agent-text.js';
import { HistorySummaryCells } from './HistorySummaryCells.js';
import { PinControl } from './result/PinControl.js';
import { comparisonRunLabels } from './comparison/run-labels.js';
import { terminal } from './terminal.js';
import type { RunScope } from './types.js';

const columns = [
  { key: 'select', label: <span className="sr-only">Compare</span> },
  { key: 'run', label: 'Run' },
  { key: 'result', label: 'Result' },
  { key: 'started', label: 'Started' },
  { key: 'length', label: 'Length', numeric: true },
  { key: 'rps', label: 'Requests a second', numeric: true },
  { key: 'p95', label: 'p95 over the run', numeric: true },
  { key: 'failed', label: 'Failed', numeric: true },
  { key: 'pin', label: 'Pin' },
] as const;

export function HistoryTable({
  scope,
  page,
  selected,
  toggle,
  name,
  caption,
  stale,
}: {
  scope: RunScope;
  page: RunPage;
  selected: readonly string[];
  toggle(id: string): void;
  name(suiteId: string): string | undefined;
  caption: string;
  stale: boolean;
}) {
  const labels = comparisonRunLabels(page.items.map((run) => run.id));
  // One agent needs no telling; with a remote one among the listed runs, each row says where it ran.
  const agents = page.contexts?.some((context) => context.agent?.kind === 'remote') ?? false;
  return (
    <Table caption={caption} columns={columns} className="history-table" scrollLabel="Run history table">
      {page.items.map((run, index) => {
        const status = runStatus(run);
        const started = startedAt(run);
        const position = selected.indexOf(run.id);
        return (
          <tr key={run.id} aria-selected={position >= 0 || undefined}>
            <Td>
              <input
                type="checkbox"
                className="history-check"
                aria-label={`Compare run ${labels.get(run.id.toLowerCase())}`}
                checked={position >= 0}
                disabled={stale || !terminal(run) || (position < 0 && selected.length >= 4)}
                onChange={() => toggle(run.id)}
              />
            </Td>
            <HistoryIdentity
              run={run}
              label={labels.get(run.id.toLowerCase())!}
              context={page.contexts?.[index]}
              scope={scope}
              position={position}
              fallbackName={name(run.suiteId)}
              agents={agents}
            />
            <Td>
              <Status tone={status.tone}>{status.label}</Status>
            </Td>
            <Td muted>
              <time dateTime={started.iso} title={started.recorded ? 'Started' : 'Requested; start not recorded'}>
                {formatTime(started.iso)}
              </time>
            </Td>
            <HistorySummaryCells value={page.summaries[index]!} />
            <Td>
              <fieldset className="history-pin-actions" disabled={stale} aria-label="Run pin">
                <PinControl key={run.id} run={run} compact label={labels.get(run.id.toLowerCase())!} />
              </fieldset>
            </Td>
          </tr>
        );
      })}
    </Table>
  );
}

function HistoryIdentity({
  run,
  context,
  scope,
  position,
  fallbackName,
  label,
  agents,
}: {
  run: Run;
  agents: boolean;
  context: RunListContext | undefined;
  scope: RunScope;
  position: number;
  fallbackName: string | undefined;
  label: string;
}) {
  const suite = context?.suiteName ?? fallbackName;
  return (
    <th scope="row" className="history-run">
      <Link to={routes.run(scope.organizationId, scope.workspaceId, run.id)} className="history-run-link">
        <span className="history-suite">{suite ?? 'Suite'}</span> <span className="number history-id">{label}</span>
        <span className="history-revision">, {context ? `rev ${context.revisionOrdinal}` : 'revision unknown'}</span>
        <span className="sr-only">, run {run.id}</span>
      </Link>
      {position === 0 && <Badge tone="accent">Baseline</Badge>}
      <HistoryPlace run={run} context={context} agents={agents} />
      {run.note && <span className="history-note">{run.note}</span>}
    </th>
  );
}

/** Where a run ran: its environment, and its agent when the listed runs did not all use the same machine. */
function HistoryPlace({ run, context, agents }: { run: Run; context: RunListContext | undefined; agents: boolean }) {
  return (
    <>
      {agents && (
        <span className="history-cell-note">
          {context?.agent ? `on ${agentLabel(context.agent)}` : 'agent not recorded'}
        </span>
      )}
      {run.environment && <span className="history-cell-note">in {run.environment.name}</span>}
    </>
  );
}
