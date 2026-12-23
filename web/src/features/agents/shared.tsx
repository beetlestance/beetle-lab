import type { AgentItem } from '@beetle/contracts/api';
import { useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { useToast } from '../../components/Toast.js';
import { ConfirmAction } from '../access/ConfirmAction.js';
import { useAccessAction } from '../access/useAccessAction.js';

export const statuses: Record<AgentItem['status'], { tone: 'pass' | 'warn' | 'fail'; label: string }> = {
  ready: { tone: 'pass', label: 'Connected' },
  not_ready: { tone: 'warn', label: 'Connected, not ready' },
  offline: { tone: 'warn', label: 'Offline' },
  pending: { tone: 'warn', label: 'Waiting to join' },
  revoked: { tone: 'fail', label: 'Revoked' },
};
export const size = (capacity: AgentItem['capacity']) =>
  capacity
    ? `${(capacity.cpuMillis / 1000).toLocaleString()} CPU, ${(capacity.memoryBytes / 1024 ** 3).toFixed(1)} GiB`
    : 'Not reported';

export function RevokeAgent({ agent, own, onClose }: { agent: AgentItem; own?: boolean; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const action = useAccessAction([own ? queryKeys.myAgents : queryKeys.agents]);
  const pending = agent.status === 'pending';
  const params = { agentId: agent.id };
  const revoke = () =>
    void action
      .run(() => (own ? api.revokeMyAgent({ params }) : api.revokeAgent({ params })))
      .then((done) => {
        if (!done) return;
        toast.show(pending ? `${agent.name} is removed.` : `${agent.name} is revoked.`);
        onClose();
      });
  return (
    <ConfirmAction
      title={pending ? `Remove ${agent.name}?` : `Revoke ${agent.name}?`}
      action={pending ? 'Remove' : 'Revoke'}
      typed={agent.activeRuns > 0 ? agent.name : undefined}
      busy={action.busy}
      failure={action.failure}
      onConfirm={revoke}
      onClose={onClose}
    >
      {pending
        ? 'Its join token stops working.'
        : 'It is disconnected at once and can never reconnect. Its unfinished runs end as errored (runtime lost). To let it finish first, drain it instead.'}
    </ConfirmAction>
  );
}
