import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ApiClientResult, AgentRequirement, Suite, WorkspaceScope } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { useAccess, useWriteLocked } from '../../app/access.js';
import { queryKeys } from '../../app/queries.js';
import { Button } from '../../components/Button.js';
import { TextInput } from '../../components/Fields.js';
import { useAccessAction } from '../access/useAccessAction.js';
import { labelPattern } from './labels.js';
import './agents.css';

interface RequirementProps {
  queryKey: readonly string[];
  read: (signal: AbortSignal) => Promise<ApiClientResult<AgentRequirement>>;
  write: (label: string | null) => Promise<ApiClientResult<AgentRequirement>>;
  locked: boolean;
  /** What applies with nothing set here. */
  fallback: string;
  /** What still applies beside a label set here. */
  alongside?: string;
}
function Requirement({ queryKey, read, write, locked, fallback, alongside }: RequirementProps) {
  const query = useQuery({ queryKey, queryFn: ({ signal }) => readResult(read(signal)) });
  const action = useAccessAction([queryKey]);
  const [draft, setDraft] = useState<string | null>(null);
  if (!query.data) return null;
  const current = query.data.label;
  const valid = draft === '' || (draft !== null && labelPattern.test(draft));
  if (draft === null)
    return (
      <p className="agents-requirement">
        <span>
          Runs on{' '}
          {current ? (
            <>
              <strong>agents labelled {current}</strong>
              {alongside}
            </>
          ) : (
            fallback
          )}
          .
        </span>
        {!locked && (
          <Button
            size="sm"
            variant="text"
            aria-label="Change the required agent label"
            onClick={() => setDraft(current ?? '')}
          >
            Change
          </Button>
        )}
      </p>
    );
  const save = () => void action.run(() => write(draft || null)).then((done) => done && setDraft(null));
  return (
    <div className="agents-requirement">
      <TextInput
        label="Required agent label (empty for any)"
        value={draft}
        disabled={action.busy}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
      />
      <Button size="sm" variant="primary" disabled={!valid || action.busy} onClick={save}>
        Save
      </Button>
      <Button size="sm" variant="text" disabled={action.busy} onClick={() => setDraft(null)}>
        Cancel
      </Button>
      {action.failure && <small className="field-error">{action.failure}</small>}
    </div>
  );
}

export function WorkspaceAgentLabel({ scope }: { scope: WorkspaceScope }) {
  const api = useApi();
  const manages = useAccess().can('admin', scope.workspaceId);
  const params = { organizationId: scope.organizationId, workspaceId: scope.workspaceId };
  return (
    <Requirement
      queryKey={queryKeys.agentLabel(params.organizationId, params.workspaceId)}
      read={(signal) => api.getWorkspaceAgentLabel({ params, signal })}
      write={(label) => api.putWorkspaceAgentLabel({ params, body: { label } })}
      locked={!manages}
      fallback="any agent"
    />
  );
}

export function SuiteAgentLabel({ suite }: { suite: Pick<Suite, 'id' | 'scope'> }) {
  const api = useApi();
  const locked = useWriteLocked();
  const { organizationId, workspaceId } = suite.scope;
  const suiteId = suite.id;
  const params = { organizationId, workspaceId, suiteId };
  return (
    <Requirement
      queryKey={queryKeys.agentLabel(params.organizationId, params.workspaceId, suiteId)}
      read={(signal) => api.getSuiteAgentLabel({ params, signal })}
      write={(label) => api.putSuiteAgentLabel({ params, body: { label } })}
      locked={locked}
      fallback="any agent the workspace allows"
      alongside=" that also carry the workspace's label, if it requires one"
    />
  );
}
