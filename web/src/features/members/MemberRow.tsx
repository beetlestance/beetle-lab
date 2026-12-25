import type { OrganizationMember, OrganizationRole } from '@beetle/contracts/api';
import { useAccess } from '../../app/access.js';
import { useApi } from '../../app/api.js';
import { Badge, Status } from '../../components/Badge.js';
import { Button } from '../../components/Button.js';
import { Td } from '../../components/Table.js';
import { useToast } from '../../components/Toast.js';
import { aRole, roleLabel, when } from '../access/format.js';
import { useAccessAction } from '../access/useAccessAction.js';
import { memberName, membersChanged, workspacesText } from './data.js';
import type { Choice, Open } from './data.js';
import { RolePicker } from './RolePicker.js';

function Who({ member, failure }: { member: OrganizationMember; failure: string | null }) {
  const { me } = useAccess();
  return (
    <th scope="row">
      {memberName(member)}
      {me?.id === member.principalId && <Badge className="access-you">You</Badge>}
      {member.principalKind === 'service_account' && <Badge className="access-you">Service account</Badge>}
      {member.name && member.detail && <small className="access-sub">{member.detail}</small>}
      {member.disabled && (
        <small className="access-sub">
          <Status tone="warn">Disabled: no access while disabled</Status>
        </small>
      )}
      {failure && <small className="field-error">{failure}</small>}
    </th>
  );
}

export function MemberRow({
  organizationId,
  member,
  open,
}: {
  organizationId: string;
  member: OrganizationMember;
  open: (next: Open) => void;
}) {
  const api = useApi();
  const toast = useToast();
  const { isAdmin } = useAccess();
  const change = useAccessAction(membersChanged(organizationId));
  const who = memberName(member);
  const { principalKind, principalId } = member;
  // Another Admin is not an organization Admin's to change; the store refuses it too.
  const fixed = member.role === 'admin' && !isAdmin;
  const setRole = (role: OrganizationRole) =>
    void change
      .run(() =>
        api.patchOrganizationMember({ params: { organizationId, principalKind, principalId }, body: { role } }),
      )
      .then((done) => done && toast.show(`${who} is now ${aRole(role)} of the organization.`));
  const pick = (choice: Choice) =>
    choice === 'chosen' ? open({ kind: 'workspaces', member, chosenOnly: true }) : setRole(choice);
  const text = workspacesText(member);
  return (
    <tr>
      <Who member={member} failure={change.failure} />
      <Td data-label="Role">
        {fixed ? roleLabel.admin : <RolePicker member={member} busy={change.busy} onPick={pick} />}
      </Td>
      <Td data-label="Workspaces">
        {member.role === 'admin' ? (
          text
        ) : (
          <Button
            size="sm"
            variant="text"
            className="members-workspaces"
            aria-label={`Workspaces of ${who}: ${text}`}
            onClick={() => open({ kind: 'workspaces', member, chosenOnly: member.role === null })}
          >
            {text}
          </Button>
        )}
      </Td>
      <Td data-label="Last seen" muted>
        {when(member.lastSeenAt)}
      </Td>
      <Td className="access-row-actions">
        {!fixed && (
          <Button
            size="sm"
            variant="text"
            aria-label={`Remove ${who}`}
            onClick={() => open({ kind: 'remove', member })}
          >
            Remove
          </Button>
        )}
      </Td>
    </tr>
  );
}
