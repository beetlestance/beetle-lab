import { useQuery } from '@tanstack/react-query';
import type { WorkspaceScope } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { useAccess } from '../../app/access.js';
import { queryKeys } from '../../app/queries.js';
import { Checkbox } from '../../components/Fields.js';
import { useAccessAction } from '../access/useAccessAction.js';
import './agents.css';

/** Decision 083: whether runs in this workspace may go to the personal agent of whoever starts them. */
export function PersonalAgentsSetting({ scope }: { scope: WorkspaceScope }) {
  const api = useApi();
  const { organizationId, workspaceId } = scope;
  const manages = useAccess().can('admin', workspaceId);
  const params = { organizationId, workspaceId };
  const queryKey = queryKeys.personalAgents(organizationId, workspaceId);
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => readResult(api.getWorkspacePersonalAgents({ params, signal })),
  });
  const action = useAccessAction([queryKey, queryKeys.runAgents(organizationId, workspaceId)]);
  if (!query.data) return null;
  return (
    <div className="agents-requirement">
      <Checkbox
        label="Allow personal agents. A person may run a test here on their own machine, which needs no required label."
        checked={query.data.allowed}
        disabled={!manages || action.busy}
        onChange={(event) => {
          const allowed = event.target.checked;
          void action.run(() => api.putWorkspacePersonalAgents({ params, body: { allowed } }));
        }}
      />
      {action.failure && <small className="field-error">{action.failure}</small>}
    </div>
  );
}
