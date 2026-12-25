import { useState } from 'react';
import type { OrganizationMember } from '@beetle/contracts/api';
import { useApi } from '../../app/api.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { useToast } from '../../components/Toast.js';
import { roleLabel, workspaceRoleHelp } from '../access/format.js';
import { useAccessAction } from '../access/useAccessAction.js';
import { CHANGED_AT_ONCE, changedPicks, memberName, membersChanged } from './data.js';
import type { Picks } from './data.js';
import { WorkspacePicks } from './WorkspacePicks.js';

/** Why the picks cannot be saved yet, if they cannot. */
function problem(whole: boolean, picks: Picks, changed: number): string | undefined {
  if (!whole && !Object.values(picks).some(Boolean))
    return 'Choose at least one workspace. To take all access away, remove the member instead.';
  return changed > CHANGED_AT_ONCE ? `Change at most ${CHANGED_AT_ONCE} workspaces at a time.` : undefined;
}

/** One member's roles on single workspaces. Workspaces that are not changed here are not sent. */
export function WorkspacesDialog({
  organizationId,
  member,
  chosenOnly,
  onClose,
}: {
  organizationId: string;
  member: OrganizationMember;
  chosenOnly: boolean;
  onClose: () => void;
}) {
  const api = useApi();
  const toast = useToast();
  const action = useAccessAction(membersChanged(organizationId));
  const [held] = useState<Picks>(() =>
    Object.fromEntries(member.workspaces.map((entry) => [entry.workspaceId, entry.role])),
  );
  const [picks, setPicks] = useState(held);
  const who = memberName(member);
  const whole = chosenOnly ? null : member.role;
  const workspaces = changedPicks(held, picks);
  const losesWhole = chosenOnly && member.role !== null;
  const blocked = problem(whole !== null, picks, workspaces.length);
  const save = () => {
    const { principalKind, principalId } = member;
    const body = { ...(losesWhole ? { role: null } : {}), ...(workspaces.length > 0 ? { workspaces } : {}) };
    void action
      .run(() => api.patchOrganizationMember({ params: { organizationId, principalKind, principalId }, body }))
      .then((done) => {
        if (!done) return;
        toast.show(`The workspaces of ${who} are saved.`);
        onClose();
      });
  };
  return (
    <Dialog
      title={`Workspaces of ${who}`}
      onClose={onClose}
      dismissible={!action.busy}
      description={
        whole
          ? `${roleLabel[whole]} in every workspace. A role here counts where it is higher.`
          : `They see only the workspaces chosen here.${losesWhole ? ` Saving takes away ${roleLabel[member.role!]} on the organization.` : ''}`
      }
      actions={
        <>
          <Button variant="text" disabled={action.busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={blocked !== undefined || (!losesWhole && workspaces.length === 0)}
            loading={action.busy}
            loadingLabel="Saving…"
            onClick={save}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="access-form">
        <WorkspacePicks organizationId={organizationId} whole={whole} picks={picks} onChange={setPicks} />
        <p className="access-note">{blocked ?? workspaceRoleHelp}</p>
        {action.failure && <Banner tone="danger">{action.failure}</Banner>}
      </div>
    </Dialog>
  );
}
