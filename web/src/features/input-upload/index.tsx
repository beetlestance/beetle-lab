import { inputScopeKey } from './scope.js';
import { useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ApiClient, InputTransferClient, Workspace } from '@beetle/contracts/api';
import { useApi, useInputTransfers } from '../../app/api.js';
import { FolderPicker } from './FolderPicker.js';
import { useUploadOwner } from './useUploadOwner.js';
import { Dialog } from '../../components/Dialog.js';
import { stageViews } from './stages.js';
import type { StageView } from './stage-kit.js';
import { maximumBytes, uploadStage } from './view.js';
import './upload.css';

interface UploadProps {
  workspace: Workspace;
  /** With `onClose` this is Overlay / Upload input; closing it retires the draft. */
  onClose?: () => void;
  /** Opens a created input's detail, offered once the record exists (Published, Failed). */
  openInput?: (id: string) => void;
}

/** Prepared bytes and request identities retire with their workspace or client. */
export function UploadInput(props: UploadProps) {
  const api = useApi();
  const transfers = useInputTransfers();
  if (!transfers)
    return (
      <section className="notice" aria-label="Upload input">
        <h2>Upload input</h2>
        <p>Input transfer is unavailable for this session.</p>
        <button disabled>Upload input</button>
      </section>
    );
  const identity = inputScopeKey(props.workspace, api, transfers);
  return <UploadScope key={identity} {...props} api={api} transfers={transfers} />;
}

function Frame({
  view,
  onClose,
  busy,
  children,
}: {
  view: StageView;
  onClose?: (() => void) | undefined;
  busy: boolean;
  children: ReactNode;
}) {
  if (!onClose)
    return (
      <section className="input-upload content-section" aria-label="Upload input">
        <header>
          <h2>{view.title}</h2>
          {view.description && <div className="upload-lede">{view.description}</div>}
        </header>
        {children}
        <div className="actions upload-actions">{view.actions}</div>
      </section>
    );
  return (
    <Dialog
      title={view.title}
      description={view.description}
      onClose={onClose}
      dismissible={!busy}
      actions={view.actions}
      className="upload-dialog"
    >
      <div className="input-upload input-upload-dialog">{children}</div>
    </Dialog>
  );
}

type ScopeProps = UploadProps & { api: ApiClient; transfers: InputTransferClient };
function UploadScope({ workspace, api, transfers, onClose, openInput }: ScopeProps) {
  const formId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [file, setFile] = useState<File>();
  const [folder, selectFolder] = useState({ id: workspace.rootFolderId, label: 'Workspace root' });
  const [generation, setGeneration] = useState(0);
  const { state, workflow } = useUploadOwner(api, transfers, workspace);
  const pick = (chosen: File | undefined) => {
    if (state.retained) return;
    // A typed name survives choosing another file; a name taken from the previous file follows the new one.
    if (chosen && (!name.trim() || name === file?.name.slice(0, 128))) setName(chosen.name.slice(0, 128));
    setFile(chosen);
  };
  const discard = () => {
    workflow.current?.discard();
    setFile(undefined);
    setName('');
    setGeneration((value) => value + 1);
  };
  const form = (
    <form
      id={formId}
      className="upload-fields"
      onSubmit={(event) => {
        event.preventDefault();
        if (file) workflow.current?.start(file, name, folder.id);
      }}
    >
      <label htmlFor="upload-name">Input name</label>
      <input id="upload-name" maxLength={200} value={name} onChange={(event) => setName(event.target.value)} />
      <FolderPicker workspace={workspace} selected={folder} select={selectFolder} disabled={state.retained} />
    </form>
  );
  const view = stageViews[uploadStage(state, file)]({
    workspace,
    state,
    workflow: workflow.current,
    file,
    label: name.trim() || file?.name || 'input',
    form,
    formId,
    canSubmit: !!file && !!name.trim() && file.size <= maximumBytes,
    open: () => picker.current?.click(),
    pick,
    discard,
    close: onClose,
    openInput,
  });
  return (
    <Frame view={view} onClose={onClose} busy={state.busy}>
      {view.body}
      {/* After the body, so the dialog's first focus lands on a visible control, not this hidden picker. */}
      <input
        key={generation}
        ref={picker}
        id="upload-file"
        className="sr-only"
        type="file"
        tabIndex={-1}
        aria-label="Input file"
        disabled={state.retained}
        onChange={(event) => pick(event.target.files?.[0])}
      />
    </Frame>
  );
}
