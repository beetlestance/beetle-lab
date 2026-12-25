import { useId } from 'react';
import { TOKEN_PERMISSION_LABELS, usablePermissions } from '@beetle/contracts/api';
import type { TokenPermission } from '@beetle/contracts/api';
import { useAccess } from '../../app/access.js';
import { permissionGroups, permissionHints } from './model.js';

/** What the signed-in person's role can use at all: the rest is shown, explained and cannot be ticked. */
export function useUsablePermissions(): TokenPermission[] {
  const { isAdmin, holds } = useAccess();
  return usablePermissions({ installation: isAdmin, holds });
}

const neededRole: Record<Exclude<TokenPermission, 'read'>, string> = {
  run: 'Executor or higher in a workspace',
  edit: 'Editor or higher in a workspace',
  settings: 'Admin of an organization',
  agents: 'the Owner or an installation Admin',
};

/** Why a box cannot be changed, or nothing when it can. */
function fixed(permission: TokenPermission, usable: readonly TokenPermission[]): string | undefined {
  if (permission === 'read') return 'Always on.';
  if (usable.includes(permission)) return undefined;
  return `Your role cannot use this: it needs ${neededRole[permission]}.`;
}

/**
 * Decision 081: the permissions of a token or a connection, one line each. A box that cannot be changed stays
 * focusable, so its reason is read out; `disabled` would take it out of reach of the keyboard.
 */
export function PermissionFields({
  value,
  onChange,
}: {
  value: readonly TokenPermission[];
  onChange: (value: TokenPermission[]) => void;
}) {
  const usable = useUsablePermissions();
  const prefix = useId();
  const toggle = (permission: TokenPermission, on: boolean) =>
    onChange(on ? [...value, permission] : value.filter((entry) => entry !== permission));
  return (
    <div className="permission-groups">
      {permissionGroups.map((group) => (
        <fieldset key={group.title} className="permission-group">
          <legend>{group.title}</legend>
          {group.permissions.map((permission) => {
            const id = `${prefix}-${permission}`;
            const reason = fixed(permission, usable);
            const checked = permission === 'read' || (usable.includes(permission) && value.includes(permission));
            return (
              <div key={permission} className="permission-row">
                <label className="checkbox" htmlFor={id}>
                  <input
                    id={id}
                    type="checkbox"
                    checked={checked}
                    aria-disabled={reason ? true : undefined}
                    aria-describedby={`${id}-hint`}
                    onChange={(event) => {
                      if (!reason) toggle(permission, event.target.checked);
                    }}
                  />
                  {TOKEN_PERMISSION_LABELS[permission]}
                </label>
                <small className="field-hint" id={`${id}-hint`}>
                  {permissionHints[permission]}
                  {reason && <em> {reason}</em>}
                </small>
              </div>
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}
