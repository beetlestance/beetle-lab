import { useId, useRef } from 'react';
import type { OrganizationMember } from '@beetle/contracts/api';
import { useAccess } from '../../app/access.js';
import { Button } from '../../components/Button.js';
import { organizationRoles, roleHelp, roleLabel } from '../access/format.js';
import { memberName } from './data.js';
import type { Choice } from './data.js';

const choices: readonly { value: Choice; name: string; help: string }[] = [
  ...organizationRoles.map((value) => ({ value, name: roleLabel[value], help: roleHelp[value] })),
  { value: 'chosen', name: 'Chosen workspaces', help: 'No role on the organization, only on the workspaces you pick.' },
];

/** Why a choice is off for this member, if it is. */
function offReason(choice: Choice, member: OrganizationMember, installationAdmin: boolean): string | undefined {
  if (choice !== 'admin') return undefined;
  if (member.principalKind === 'service_account') return 'Never for a service account.';
  return installationAdmin ? undefined : 'Only the Owner or an installation Admin gives this.';
}

/** The role on the whole organization, with what each one may do. The browser closes the menu and returns focus. */
export function RolePicker({
  member,
  busy,
  onPick,
}: {
  member: OrganizationMember;
  busy: boolean;
  onPick: (choice: Choice) => void;
}) {
  const { isAdmin } = useAccess();
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const current: Choice = member.role ?? 'chosen';
  const name = choices.find((choice) => choice.value === current)!.name;
  const pick = (choice: Choice) => {
    menu.current?.hidePopover();
    if (choice !== current) onPick(choice);
  };
  return (
    <>
      <Button size="sm" disabled={busy} popoverTarget={id} aria-label={`Role of ${memberName(member)}: ${name}`}>
        {name} <span aria-hidden="true">▾</span>
      </Button>
      <div ref={menu} id={id} popover="auto" className="role-menu" role="group" aria-label="Role on the organization">
        {choices.map((choice) => {
          const off = offReason(choice.value, member, isAdmin);
          return (
            <button
              key={choice.value}
              type="button"
              className="role-option"
              aria-pressed={choice.value === current}
              disabled={off !== undefined}
              onClick={() => pick(choice.value)}
            >
              <strong>{choice.name}</strong>
              <span>{off ?? choice.help}</span>
            </button>
          );
        })}
      </div>
    </>
  );
}
