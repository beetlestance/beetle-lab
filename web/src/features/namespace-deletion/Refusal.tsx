import type { ApiClientFailure, Folder, Organization, Workspace } from '@beetle/contracts/api';
import { Link } from 'react-router-dom';
import { errorMessage } from '../../app/api.js';
import { routes } from '../../app/routes.js';
import { Button, buttonClass } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { shortId } from '../workspace-overview/format.js';
import { ActiveWorkspaces } from './ActiveWorkspaces.js';
import { FolderContents, useRunsInProgress, WorkspaceWork } from './Blockers.js';
import type { Copy, Mode } from './copy.js';
import type { Target } from './useDeletion.js';

interface Props {
  target: Target;
  mode: Mode;
  copy: Copy;
  failure: ApiClientFailure;
  onClose: () => void;
}

/**
 * A definitive refusal. Beetle's reply names only a code and, for organizations, the
 * `active` reason; what blocks the action is read from the lists the page can see.
 */
export function Refusal({ target, mode, copy, failure, onClose }: Props) {
  const protocol = failure.protocol;
  const conflict = protocol?.code === 'conflict';
  if (target.kind === 'organization' && conflict && protocol.reason === 'active')
    return <OrganizationBlocked organization={target.entity} mode={mode} onClose={onClose} />;
  if (target.kind === 'workspace' && conflict)
    return <WorkspaceBlocked workspace={target.entity} copy={copy} onClose={onClose} />;
  if (target.kind === 'folder' && conflict)
    return <FolderNotEmpty folder={target.entity} copy={copy} onClose={onClose} />;
  return (
    <Dialog
      title={copy.refused}
      role="alertdialog"
      onClose={onClose}
      description={
        conflict ? `${copy.refusedBody} It changed since this page loaded; close and try again.` : errorMessage(failure)
      }
      actions={<Button onClick={onClose}>Close</Button>}
    />
  );
}

function OrganizationBlocked({
  organization,
  mode,
  onClose,
}: {
  organization: Organization;
  mode: Mode;
  onClose: () => void;
}) {
  const verb = mode === 'retire' ? 'retired' : 'deleted';
  return (
    <Dialog
      title={`${organization.name} still has active workspaces`}
      role="alertdialog"
      description={`${mode === 'retire' ? 'Retire' : 'Delete'} its workspaces first. An organization whose workspaces are all ${verb} is ${verb} the same way, and its address becomes free to reuse.`}
      onClose={onClose}
      actions={
        <>
          <Link className={buttonClass()} to={routes.organizationWorkspaces(organization.id)} onClick={onClose}>
            View workspaces
          </Link>
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      <ActiveWorkspaces organization={organization} />
    </Dialog>
  );
}

function WorkspaceBlocked({ workspace, copy, onClose }: { workspace: Workspace; copy: Copy; onClose: () => void }) {
  const progress = useRunsInProgress(workspace);
  const organizationId = workspace.scope.organizationId;
  const only = progress.runs.length === 1 && !progress.more ? progress.runs[0] : undefined;
  const open = only
    ? { to: routes.run(organizationId, workspace.id, only.id), label: `Open run ${shortId(only.id)}` }
    : progress.runs.length
      ? { to: routes.runs(organizationId, workspace.id), label: 'Open runs' }
      : undefined;
  return (
    <Dialog
      title={copy.refused}
      role="alertdialog"
      description={copy.refusedBody}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Close
          </Button>
          {open && (
            <Link className={buttonClass()} to={open.to} onClick={onClose}>
              {open.label}
            </Link>
          )}
        </>
      }
    >
      <WorkspaceWork workspace={workspace} progress={progress} />
    </Dialog>
  );
}

function FolderNotEmpty({ folder, copy, onClose }: { folder: Folder; copy: Copy; onClose: () => void }) {
  const { organizationId, workspaceId } = folder.scope;
  return (
    <Dialog
      title={copy.refused}
      role="alertdialog"
      description={copy.refusedBody}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Close
          </Button>
          <Link
            className={buttonClass()}
            to={routes.suitesFolder(organizationId, workspaceId, folder.id)}
            onClick={onClose}
          >
            Open {folder.name}
          </Link>
        </>
      }
    >
      <FolderContents folder={folder} />
    </Dialog>
  );
}
