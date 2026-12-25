import type {
  ApiClientFailure,
  Folder,
  NamespaceBlockers,
  Organization,
  Suite,
  Workspace,
} from '@beetle/contracts/api';
import { Link } from 'react-router-dom';
import { errorMessage } from '../../app/api.js';
import { routes } from '../../app/routes.js';
import { Button, buttonClass } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { shortId } from '../workspace-overview/format.js';
import { ActiveWorkspaces } from './ActiveWorkspaces.js';
import { FolderContents, WorkspaceWork } from './Blockers.js';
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
 * A definitive refusal. Beetle names the reason (`active`, `unfinished`, `not_empty`) and a
 * bounded list of what blocks it; a conflict without a reason is a stale version.
 */
/** The reason that explains each kind of refusal; any other conflict is a stale version. */
const explained = { organization: 'active', workspace: 'unfinished', folder: 'not_empty', suite: 'not_empty' } as const;

export function Refusal({ target, mode, copy, failure, onClose }: Props) {
  const conflict = failure.protocol?.code === 'conflict' ? failure.protocol : undefined;
  if (conflict && conflict.reason === explained[target.kind])
    return <Blocked target={target} mode={mode} copy={copy} blockers={conflict.blockers} onClose={onClose} />;
  return (
    <Dialog
      title={copy.refused}
      role="alertdialog"
      onClose={onClose}
      description={conflict ? 'It changed since this page loaded; close and try again.' : errorMessage(failure)}
      actions={<Button onClick={onClose}>Close</Button>}
    />
  );
}

function Blocked({
  target,
  mode,
  copy,
  blockers,
  onClose,
}: Omit<Props, 'failure'> & { blockers: NamespaceBlockers | undefined }) {
  switch (target.kind) {
    case 'organization':
      return <OrganizationBlocked organization={target.entity} mode={mode} blockers={blockers} onClose={onClose} />;
    case 'workspace':
      return <WorkspaceBlocked workspace={target.entity} copy={copy} blockers={blockers} onClose={onClose} />;
    case 'folder':
      return <FolderNotEmpty folder={target.entity} copy={copy} blockers={blockers} onClose={onClose} />;
    case 'suite':
      return <SuiteInUse suite={target.entity} copy={copy} onClose={onClose} />;
  }
}

function Unlisted() {
  return <p className="deletion-muted">Beetle could not list what blocks it.</p>;
}

function OrganizationBlocked({
  organization,
  mode,
  blockers,
  onClose,
}: {
  organization: Organization;
  mode: Mode;
  blockers: NamespaceBlockers | undefined;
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
      <ActiveWorkspaces workspaces={blockers?.workspaces} />
    </Dialog>
  );
}

/** The run to open from Delete workspace / Blocked: the only one when Beetle named exactly one. */
function openRuns(workspace: Workspace, runs: NamespaceBlockers['runs']) {
  const organizationId = workspace.scope.organizationId;
  const only = runs?.total === 1 ? runs.items[0] : undefined;
  if (only) return { to: routes.run(organizationId, workspace.id, only.id), label: `Open run ${shortId(only.id)}` };
  return runs?.total ? { to: routes.runs(organizationId, workspace.id), label: 'Open runs' } : undefined;
}

function WorkspaceBlocked({
  workspace,
  copy,
  blockers,
  onClose,
}: {
  workspace: Workspace;
  copy: Copy;
  blockers: NamespaceBlockers | undefined;
  onClose: () => void;
}) {
  const open = openRuns(workspace, blockers?.runs);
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
      {blockers ? <WorkspaceWork workspace={workspace} blockers={blockers} /> : <Unlisted />}
    </Dialog>
  );
}

function SuiteInUse({ suite, copy, onClose }: { suite: Suite; copy: Copy; onClose: () => void }) {
  const { organizationId, workspaceId } = suite.scope;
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
          <Link className={buttonClass()} to={routes.runs(organizationId, workspaceId)} onClick={onClose}>
            Open runs
          </Link>
        </>
      }
    />
  );
}

function FolderNotEmpty({
  folder,
  copy,
  blockers,
  onClose,
}: {
  folder: Folder;
  copy: Copy;
  blockers: NamespaceBlockers | undefined;
  onClose: () => void;
}) {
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
      {blockers?.contents ? <FolderContents folder={folder} blockers={blockers} /> : <Unlisted />}
    </Dialog>
  );
}
