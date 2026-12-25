import type { AccessUser } from '@beetle/contracts/api';
import { useApi } from '../../app/api.js';
import { useToast } from '../../components/Toast.js';
import { queryKeys } from '../../app/queries.js';
import { ConfirmAction } from './ConfirmAction.js';
import { personName } from './format.js';
import { useAccessAction } from './useAccessAction.js';

export type UserChange = { kind: 'admin' | 'none' | 'disable' | 'enable' | 'transfer'; user: AccessUser };

const refresh = [queryKeys.accessUsers, queryKeys.accessMe, queryKeys.allTokens] as const;

/** The one confirmation for every change to a person's installation-wide access. */
export function UserDialog({ change, onClose }: { change: UserChange; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const action = useAccessAction(refresh);
  const { kind, user } = change;
  const who = personName(user.name, user.email);
  const send = () => {
    const userId = user.id;
    const call = () =>
      kind === 'transfer'
        ? api.transferOwnership({ body: { userId } })
        : api.patchAccessUser({
            params: { userId },
            body:
              kind === 'disable' || kind === 'enable' ? { disabled: kind === 'disable' } : { installationRole: kind },
          });
    void action.run(call).then((done) => {
      if (!done) return;
      toast.show(doneText(kind, who));
      onClose();
    });
  };
  const copy = copyFor(kind, who);
  return (
    <ConfirmAction
      title={copy.title}
      action={copy.action}
      danger={kind !== 'none' && kind !== 'enable'}
      typed={kind === 'transfer' ? (user.email ?? who) : undefined}
      busy={action.busy}
      failure={action.failure}
      onConfirm={send}
      onClose={onClose}
    >
      {copy.body}
    </ConfirmAction>
  );
}

function doneText(kind: UserChange['kind'], who: string): string {
  if (kind === 'transfer') return `${who} is now the Owner.`;
  if (kind === 'disable') return `${who} is disabled.`;
  if (kind === 'enable') return `${who} is enabled.`;
  return kind === 'admin' ? `${who} is now an Admin.` : `${who} is no longer an Admin.`;
}

function copyFor(kind: UserChange['kind'], who: string): { title: string; action: string; body: string } {
  switch (kind) {
    case 'admin':
      return {
        title: `Make ${who} an installation Admin?`,
        action: 'Make Admin',
        body: 'An installation Admin sees and changes everything in every organization, including settings, users, service accounts and tokens. Only an Owner can take that back.',
      };
    case 'none':
      return {
        title: `Remove Admin from ${who}?`,
        action: 'Remove Admin',
        body: 'They keep only the roles they hold in organizations and workspaces. With none, they see nothing until someone gives them one.',
      };
    case 'disable':
      return {
        title: `Disable ${who}?`,
        action: 'Disable',
        body: 'This ends their sessions and stops their automation tokens working at once. They cannot sign in until you enable them again. Nothing they created is deleted.',
      };
    case 'enable':
      return {
        title: `Enable ${who}?`,
        action: 'Enable',
        body: 'They can sign in again with their roles as they were. Their old sessions and tokens stay ended; they create new tokens themselves.',
      };
    case 'transfer':
      return {
        title: `Transfer ownership to ${who}?`,
        action: 'Transfer ownership',
        body: 'There is exactly one Owner. After this you become an Admin and only the new Owner can change this again. Type their email (or name) to confirm.',
      };
  }
}
