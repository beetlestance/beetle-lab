import { Link } from 'react-router-dom';
import type { Run } from '@beetle/contracts/api';
import { routes } from '../../app/routes.js';
import { shortId } from '../run-results/format.js';

/** A retried Run names its source (decision 050); an ordinary Run renders nothing. */
export function RetryOf({ run }: { run: Pick<Run, 'retryOf' | 'scope'> }) {
  if (!run.retryOf) return null;
  const { organizationId, workspaceId } = run.scope;
  return (
    <>
      {' · '}
      <Link to={routes.run(organizationId, workspaceId, run.retryOf)}>
        Retry of run <span className="number">{shortId(run.retryOf)}</span>
      </Link>
    </>
  );
}
