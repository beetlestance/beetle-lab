import type { WorkspaceScope } from '@beetle/contracts/api';
import { ApiFailure, errorMessage } from '../../app/api.js';
import { Banner } from '../../components/Banner.js';
import { useRunPreview } from './useRunPreview.js';

/** A local run also needs an agent named at start; that is not something wrong with the suite. */
const atStart = new Set(['agent_required']);
/** The server's own check of the saved revision: it sees limits and files too. */
export function SavedCheck({
  scope,
  revisionId,
  environmentId,
}: {
  scope: WorkspaceScope;
  revisionId: string;
  environmentId: string;
}) {
  const preview = useRunPreview(scope, revisionId, environmentId);
  if (preview.error)
    return (
      <Banner tone="danger">
        {preview.error instanceof ApiFailure ? errorMessage(preview.error.failure) : 'The check could not be read.'}
      </Banner>
    );
  if (!preview.data) return <p className="editor-note">Checking the saved revision…</p>;
  const problems = preview.data.problems.filter((item) => !atStart.has(item.code));
  if (!problems.length) return <p className="editor-note">The saved revision is ready to run here.</p>;
  return (
    <Banner tone="warning" title="Not ready" live={false}>
      <ul className="suite-environment-gaps">
        {problems.map((item) => (
          <li key={`${item.code} ${item.path} ${item.message}`}>{item.message}</li>
        ))}
      </ul>
    </Banner>
  );
}
