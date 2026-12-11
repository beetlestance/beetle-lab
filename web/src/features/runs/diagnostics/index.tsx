import { artifactDownload } from '@beetle/contracts';
import { runArtifactContentPath } from '@beetle/contracts/api';
import { Dialog } from '../../../components/Dialog.js';
import { Button, buttonClass } from '../../../components/Button.js';
import { useState } from 'react';
import type { Artifact } from '@beetle/contracts';
import type { RunArtifactParams } from '@beetle/contracts/api';
import { diagnosticText } from '@beetle/contracts/k6-diagnostics';
import type { K6Diagnostics } from '@beetle/contracts/k6-diagnostics';
import { useApi } from '../../../app/api.js';
import { useArtifactReport } from '../../../lib/use-artifact-report.js';
import { diagnosticReads } from './read.js';
import '../result/cause.css';
type Params = Omit<RunArtifactParams, 'artifactId'>;
export function PublishedDiagnostics({ params, artifacts }: { params: Params; artifacts: readonly Artifact[] }) {
  const matches = artifacts.filter((artifact) => artifact.kind === 'k6-diagnostics');
  if (matches.length === 0) return <p>Native diagnostic history was not recorded for this attempt.</p>;
  if (matches.length !== 1) return <p role="alert">Multiple diagnostic artifacts were published; none selected.</p>;
  const artifact = matches[0]!;
  return (
    <DiagnosticSelection
      key={`${params.organizationId}/${params.workspaceId}/${params.attemptId}/${artifact.sha256}`}
      params={{ ...params, artifactId: artifact.artifactId }}
      artifact={artifact}
    />
  );
}
function DiagnosticSelection({ params, artifact }: { params: RunArtifactParams; artifact: Artifact }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="result-log-entry" aria-label="Native diagnostic history">
      <Button size="sm" onClick={() => setOpen(true)}>
        Open the sanitized log
      </Button>
      <p className="result-muted">
        Ordered records with native messages, URLs and dynamic values omitted; not live output or a stderr replay.
      </p>
      {open && (
        <Dialog
          title="Sanitized k6 log"
          onClose={() => setOpen(false)}
          actions={
            <>
              <Button variant="text" onClick={() => setOpen(false)}>
                Close
              </Button>
              <a
                className={buttonClass('primary')}
                href={runArtifactContentPath(params)}
                download={artifactDownload(artifact).filename}
              >
                Download
              </a>
            </>
          }
        >
          <p>
            Only recorded fixed messages are shown. Native messages, URLs and dynamic values were omitted during
            capture.
          </p>
          <DiagnosticRead params={params} artifact={artifact} />
        </Dialog>
      )}
    </section>
  );
}
function DiagnosticRead({ params, artifact }: { params: RunArtifactParams; artifact: Artifact }) {
  const { state, retry } = useArtifactReport({ params, artifact }, diagnosticReads, useApi());
  if (state.status === 'ready') return <DiagnosticSummary report={state.value} />;
  if (state.status === 'loading') return <p role="status">Loading diagnostic history…</p>;
  return (
    <>
      <p role="alert">Diagnostic history could not be verified.</p>
      <Button size="sm" onClick={retry}>
        Retry diagnostic history
      </Button>
    </>
  );
}
const capture = (report: K6Diagnostics) =>
  [
    ['Observed bytes', report.observedBytes],
    ['Records', report.observedRecords],
    ['Redacted records', report.redactedRecords],
    ['Invalid segments', report.invalidSegments],
    ['Beyond the retained limit', report.droppedRecords],
  ] as const;

export function DiagnosticSummary({ report }: { report: K6Diagnostics }) {
  return (
    <>
      <p className="result-cause-lead">
        Capture coverage: {report.coverage}. {report.records.length} record{report.records.length === 1 ? '' : 's'}{' '}
        retained.
      </p>
      <dl className="result-cause-rows">
        {capture(report).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {report.coverage === 'partial' && (
        <p>Capture is incomplete; this history cannot establish that no other diagnostics occurred.</p>
      )}
      {report.records.length === 0 && (
        <p>No diagnostic records retained. Check coverage before interpreting this as silence.</p>
      )}
      <ol className="diagnostic-records">
        {report.records.map((record) => (
          <li key={record.sequence}>
            <code>
              #{record.sequence} [{record.level}]
            </code>{' '}
            {diagnosticText(record.code)}
          </li>
        ))}
      </ol>
    </>
  );
}
