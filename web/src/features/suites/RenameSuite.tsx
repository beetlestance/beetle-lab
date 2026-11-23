import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ApiClientFailure, PatchSuiteRequest, Suite, Workspace } from '@beetle/contracts/api';
import { useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { useSessionAccess } from '../../app/session.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { TextInput } from '../../components/Fields.js';
import { useToast } from '../../components/Toast.js';
import { findFolder, useFolders } from './folders.js';
import { useWrite, WriteStatus } from './useWrite.js';
import './folder-dialog.css';

/** "Rename" on the suite header; opens Overlay / Rename. */
export function RenameSuiteButton({ suite, workspace }: { suite: Suite; workspace: Workspace }) {
  const [open, setOpen] = useState(false);
  const { readOnly } = useSessionAccess();
  return (
    <>
      <Button variant="text" disabled={readOnly} onClick={() => setOpen(true)}>
        Rename
      </Button>
      {open && <RenameSuite suite={suite} workspace={workspace} close={() => setOpen(false)} />}
    </>
  );
}

type Refusal = 'name' | 'changed' | undefined;

function refusalOf(failure: ApiClientFailure | null): Refusal {
  const protocol = failure?.protocol;
  if (protocol?.code !== 'conflict') return undefined;
  const name = protocol.fields.some(
    (field) => field.code === 'conflict' && (field.path === '/name' || field.path === '/metadata/name'),
  );
  return name ? 'name' : protocol.fields.length === 0 && !protocol.reason ? 'changed' : undefined;
}

function useRename(suite: Suite, workspace: Workspace, close: () => void) {
  const api = useApi();
  const client = useQueryClient();
  const toast = useToast();
  const { organizationId } = workspace.scope;
  const key = queryKeys.suite(organizationId, workspace.id, suite.id);
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: key });
    await client.invalidateQueries({ queryKey: queryKeys.suites(organizationId, workspace.id) });
  };
  const write = useWrite<PatchSuiteRequest>(
    (body, signal) =>
      api.patchSuite({ params: { organizationId, workspaceId: workspace.id, suiteId: suite.id }, body, signal }),
    async () => {
      await refresh();
      toast.show('Suite renamed.');
      close();
    },
  );
  return { write, refresh };
}

function useNameError(workspace: Workspace, suite: Suite, refused: boolean, name: string): string | undefined {
  const folders = useFolders(workspace);
  if (!refused) return undefined;
  // Names are unique per folder; suites at the top level are named after the workspace.
  const root = suite.folderId.toLowerCase() === workspace.rootFolderId.toLowerCase();
  const folder = folders.data ? findFolder(folders.data, suite.folderId) : undefined;
  const place = root ? workspace.name : folder ? folder.name : 'This folder';
  return `${place} already has a suite called ${name.trim().normalize('NFKC').toLowerCase()}. Names ignore case.`;
}

function useRenameForm(suite: Suite, workspace: Workspace, close: () => void) {
  const [name, setName] = useState(suite.name);
  const [base, setBase] = useState(suite.version);
  const { write, refresh } = useRename(suite, workspace, close);
  const refusal = refusalOf(write.failure);
  const reread = useReread(refusal === 'changed' ? write.failure : null, refresh);
  const latest = refusal === 'changed' && suite.version !== base ? suite : undefined;
  const nameError = useNameError(workspace, suite, refusal === 'name', name);
  function submit() {
    const version = latest?.version ?? base;
    setBase(version);
    void write.submit({
      scope: { kind: 'workspace', organizationId: workspace.scope.organizationId, workspaceId: workspace.id },
      requestId: crypto.randomUUID(),
      expectedVersion: version,
      name: name.trim(),
    });
  }
  function change(value: string) {
    setName(value);
    if (refusal === 'name') write.newIntent();
  }
  const blocked = write.unknown || refusal === 'name' || (refusal === 'changed' && !latest) || !name.trim();
  return { name, change, submit, write, refresh, refusal, reread, latest, nameError, blocked };
}

/**
 * Overlay / Rename with `patchSuite`. A version conflict re-reads the suite and shows
 * Overlay / Rename / Changed elsewhere; Rename again sends the latest version.
 */
export function RenameSuite({ suite, workspace, close }: { suite: Suite; workspace: Workspace; close: () => void }) {
  const { name, change, submit, write, refresh, refusal, reread, latest, nameError, blocked } = useRenameForm(
    suite,
    workspace,
    close,
  );
  return (
    <Dialog
      title="Rename suite"
      description={refusal ? undefined : 'Its revisions and runs stay with it. Run history search uses the new name.'}
      onClose={close}
      dismissible={!write.pending}
    >
      <form
        className="folder-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <fieldset disabled={write.locked}>
          <legend className="sr-only">Suite name</legend>
          <div className="folder-name-field">
            <TextInput
              label="Name"
              error={nameError}
              required
              maxLength={128}
              value={name}
              onChange={(event) => change(event.target.value)}
            />
            <span className="folder-name-count" aria-hidden="true">
              {Array.from(name).length} / 128
            </span>
          </div>
        </fieldset>
        {refusal === 'changed' && <ChangedElsewhere latest={latest} reread={reread} />}
        {!refusal && <WriteStatus write={write} refresh={refresh} />}
        <div className="dialog-actions">
          <Button variant="text" disabled={write.pending} onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" loading={write.pending} loadingLabel="Renaming…" disabled={blocked}>
            {refusal === 'changed' ? 'Rename again' : 'Rename'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Re-reads the suite once per version conflict; true once that read has settled. */
function useReread(conflict: ApiClientFailure | null, refresh: () => Promise<unknown>): boolean {
  const [settled, setSettled] = useState<ApiClientFailure | null>(null);
  useEffect(() => {
    if (!conflict) return;
    let live = true;
    void refresh().finally(() => {
      if (live) setSettled(conflict);
    });
    return () => {
      live = false;
    };
    // One re-read per refusal; `refresh` is recreated each render.
  }, [conflict]);
  return !!conflict && settled === conflict;
}

function ChangedElsewhere({ latest, reread }: { latest: Suite | undefined; reread: boolean }) {
  const lead = 'This suite was changed in another tab since you opened this.';
  return (
    <Banner tone="warning">
      {latest
        ? `${lead} Its name is now ${latest.name}. Rename again to replace it.`
        : reread
          ? `${lead} The latest version could not be read; close and open the suite again to rename it.`
          : `${lead} Reading the latest version…`}
    </Banner>
  );
}
