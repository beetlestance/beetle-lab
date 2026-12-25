import { artifactDownload } from '@beetle/contracts';
import { useId, useState } from 'react';
import { RECORDINGS } from '@beetle/contracts/recordings';
import { runArtifactContentPath } from '@beetle/contracts/api';
import type { Run, RunArtifactPage } from '@beetle/contracts/api';
import { Button } from '../../../components/Button.js';
import { Table, Td } from '../../../components/Table.js';
import { formatBytes } from '../../run-results/format.js';
import { ArtifactViewer, viewerLimit } from './ArtifactViewer.js';
import { useArtifacts } from './useArtifacts.js';
import './artifacts.css';

type Props = { run: Run; terminal: boolean; heading?: string | undefined };
/** The selected attempt may be historical; publication is never inferred from Run state. */
export function RunArtifacts(props: Props) {
  const run = props.run;
  return (
    <Inventory
      key={`${run.scope.organizationId}/${run.scope.workspaceId}/${run.id}/${run.activeAttemptId}`}
      {...props}
    />
  );
}
function Inventory({ run, terminal, heading: title = 'Published artifacts' }: Props) {
  const heading = useId();
  const { query, readPage } = useArtifacts(run, terminal);
  const page = query.data;
  return (
    <section className="run-artifacts" aria-labelledby={heading}>
      <header className="artifacts-head">
        <h2 id={heading}>{title}</h2>
        <Button size="sm" variant="text" disabled={query.isFetching} onClick={() => void readPage()}>
          Refresh artifacts
        </Button>
      </header>
      {query.isPending && <p role="status">Loading artifact inventory…</p>}
      {query.isError && (
        <p role="alert">
          Artifact inventory could not be loaded. Automatic refresh stopped; use Refresh artifacts to retry.
        </p>
      )}
      {!query.isError && page && (
        <>
          {page.availability === 'pending' && <p role="status">Artifact publication is pending.</p>}
          {page.availability === 'absent' && <p role="status">No artifact source was published for this attempt.</p>}
          <Damaged files={page.damaged} />
          {page.availability === 'ready' && <ArtifactList page={page} />}
          {page.nextCursor !== null && (
            <Button size="sm" disabled={query.isFetching} onClick={() => void readPage(page.nextCursor ?? undefined)}>
              Next artifact page
            </Button>
          )}
        </>
      )}
      <p className="artifacts-foot">
        Artifacts stay until the run is removed. The raw k6 log can be read only for a set number of days after the run
        was requested (90 unless the installation changes it), or while the run is pinned. Pin the run to keep it out of
        retention. Download progress and cancellation are handled by your browser. Verify and open checks files up to 32
        MiB and displays at most 64 KiB of text; larger or binary files are download-only.
      </p>
    </section>
  );
}

/** Files the run declared that the agent could not supply intact; they are never downloadable. */
function Damaged({ files }: { files: RunArtifactPage['damaged'] }) {
  if (!files) return null;
  const names = files.map((file) => file.relativePath).join(', ');
  return (
    <p role="alert">
      Not published: {names}. The agent could not supply a copy that matches what the run recorded (damaged, missing or
      of another size), so the run is incomplete. Files listed as published were verified.
    </p>
  );
}

/** Static description per declared kind; an unknown kind shows its own name. */
const holds: Record<string, string> = {
  'standalone-k6-script': 'The exact k6 script that ran',
  'performance-report': 'Plain-text performance report',
  'metrics-csv': 'Per-interval metrics as CSV',
  'numeric-final': 'Final k6 numbers as JSON',
  'native-summary': 'Verified native k6 summary',
  'k6-diagnostics': 'Sanitized k6 diagnostics',
  'k6-warnings': 'k6 warnings, if any',
  'k6-native-log': 'Raw k6 log (stderr), kept for a limited time',
  'target-runtime': 'Target runtime samples',
  'metric-windows': 'Recorded metric windows, each second gzipped',
  'metric-index': 'Metric window lookup index',
  'endpoint-chart': 'Endpoint chart of the whole run, kept because the metric windows end early; gzipped',
  'cpu-profile': 'CPU profile (.cpuprofile)',
  'memory-profile': 'Memory held by function (.heapprofile)',
  'cpu-profile-pprof': 'CPU profile (.pb.gz)',
  'memory-profile-pprof': 'Memory held by function (.pb.gz)',
  'heap-snapshot':
    'Heap snapshot, gzipped; can hold secrets. Downloading needs permission to run tests, or an Admin of the organization where the environment is admins only, and is recorded',
  recordings: 'What became of each chosen recording',
};
/** Native UTF-8 kinds; attachment media types stay governed by the shared download policy. */
const textKinds = new Set([
  'standalone-k6-script',
  'performance-report',
  'metrics-csv',
  'numeric-final',
  'native-summary',
  'k6-diagnostics',
  'k6-warnings',
  'k6-native-log',
  'target-runtime',
  'metric-index',
  'recordings',
]);

function ArtifactList({ page }: { page: RunArtifactPage }) {
  const [open, setOpen] = useState<string | null>(null);
  if (page.items.length === 0) return <p role="status">Published inventory is empty.</p>;
  const params = {
    organizationId: page.scope.organizationId,
    workspaceId: page.scope.workspaceId,
    runId: page.id,
    attemptId: page.attemptId,
  };
  const viewing = page.items.find((item) => item.artifactId === open);
  return (
    <>
      <Table
        caption="Artifact descriptors"
        className="artifact-inventory"
        scrollLabel="Run artifacts table"
        columns={[
          { key: 'file', label: 'File' },
          { key: 'holds', label: 'What it holds' },
          { key: 'size', label: 'Size', numeric: true },
          { key: 'open', label: 'Verify and open' },
        ]}
      >
        {page.items.map((item) => {
          const viewable = textKinds.has(item.kind) && item.bytes > 0 && item.bytes <= viewerLimit;
          return (
            <tr key={item.artifactId}>
              <Td>
                <span className="number artifact-path">{item.relativePath}</span>
              </Td>
              <Td>
                {holds[item.kind] ?? item.kind}
                <span className="artifact-sha number" title={`SHA-256 ${item.sha256}`}>
                  {item.sha256.slice(0, 12)}…
                </span>
              </Td>
              <Td numeric title={`${item.bytes} bytes`}>
                {formatBytes(item.bytes)}
              </Td>
              <Td>
                <span className="artifact-actions">
                  {viewable && (
                    <Button
                      size="sm"
                      variant="text"
                      aria-label={`Verify and open ${item.relativePath}`}
                      onClick={() => setOpen(item.artifactId)}
                    >
                      Verify and open
                    </Button>
                  )}
                  {item.kind === RECORDINGS.heapSnapshot.kind ? (
                    // Who may have it depends on its environment, which that section knows.
                    <a href="#result-profiles">See Profiles</a>
                  ) : (
                    <a
                      href={runArtifactContentPath({ ...params, artifactId: item.artifactId })}
                      download={artifactDownload(item).filename}
                      aria-label={`Download artifact ${item.relativePath}`}
                    >
                      Download
                    </a>
                  )}
                </span>
              </Td>
            </tr>
          );
        })}
      </Table>
      {viewing && <ArtifactViewer params={params} artifact={viewing} onClose={() => setOpen(null)} />}
    </>
  );
}
