import type { ExportJob } from '@beetle/contracts/api';
import { ScriptSource } from './ScriptSource.js';
import type { EarlierScript as Earlier } from './useRevisionScript.js';

const latestNote = (job: ExportJob | undefined) =>
  job?.state === 'failed'
    ? 'The newest attempt failed'
    : job?.state === 'cancelled'
      ? 'The newest attempt was cancelled'
      : job?.state === 'unknown'
        ? 'The newest attempt has no confirmed outcome'
        : 'A newer script is being prepared';

/** The last ready script of this revision while the newest export is not ready. Read-only. */
export function EarlierScript({ earlier, job }: { earlier: Earlier; job: ExportJob | undefined }) {
  const { source, text } = earlier;
  return (
    <section className="script-definition" aria-label="Last ready script">
      <h2>Last ready script</h2>
      <p className="script-note">
        {latestNote(job)}; this is the script an earlier export made from the same revision (export{' '}
        <code>{source.exportId.slice(0, 8)}</code>). Runs with plain k6: <code>k6 run {source.artifact.name}</code>.
      </p>
      {text === null ? (
        <p className="script-note">
          It is {source.artifact.bytes.toLocaleString('en-US')} bytes, too large to show here.
        </p>
      ) : (
        <ScriptSource text={text} label="Last ready script source" note="Read-only. Prepare script for a new one." />
      )}
    </section>
  );
}
