import type { OrganizationMember } from '@beetle/contracts/api';
import { useApi } from '../../app/api.js';
import { useToast } from '../../components/Toast.js';
import { ConfirmAction } from '../access/ConfirmAction.js';
import { useAccessAction } from '../access/useAccessAction.js';
import { memberName, membersChanged } from './data.js';

export function RemoveMember({
  organizationId,
  member,
  onClose,
}: {
  organizationId: string;
  member: OrganizationMember;
  onClose: () => void;
}) {
  const api = useApi();
  const toast = useToast();
  const action = useAccessAction(membersChanged(organizationId));
  const who = memberName(member);
  const { principalKind, principalId } = member;
  const remove = () =>
    void action
      .run(() => api.deleteOrganizationMember({ params: { organizationId, principalKind, principalId }, body: {} }))
      .then((done) => {
        if (!done) return;
        toast.show(`${who} no longer has access.`);
        onClose();
      });
  return (
    <ConfirmAction
      title={`Remove ${who}?`}
      action="Remove"
      busy={action.busy}
      failure={action.failure}
      onConfirm={remove}
      onClose={onClose}
    >
      They lose their role on the organization and on each of its workspaces at once. What they made stays, and other
      organizations are not affected.
      {principalKind === 'service_account' && ' Its unfinished runs in protected environments here are cancelled.'}
    </ConfirmAction>
  );
}
