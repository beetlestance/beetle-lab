import type { WorkspaceScope } from '@beetle/contracts/api';
import { ApiFailure, errorMessage } from '../../app/api.js';
import { Banner } from '../../components/Banner.js';
import { useRunPreview } from './useRunPreview.js';

/** The server's own check of the saved revision: it sees variables, limits and file contents too. */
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
  if (!preview.data.problems.length) return <p className="editor-note">The saved revision is ready to run here.</p>;
  return (
    <Banner tone="warning" title="Not ready" live={false}>
      <ul className="suite-environment-gaps">
        {preview.data.problems.map((item) => (
          <li key={`${item.code} ${item.path} ${item.message}`}>{item.message}</li>
        ))}
      </ul>
    </Banner>
  );
}
