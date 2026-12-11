import { useCallback, useState } from 'react';
import type { ApiClient, Folder, InputTransferClient, Workspace } from '@beetle/contracts/api';
import { useApi, useInputTransfers } from '../../app/api.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { TextInput } from '../../components/Fields.js';
import { UploadRecoveryActions } from '../input-upload/recovery.js';
import { inputScopeKey } from '../input-upload/scope.js';
import { useUploadOwner } from '../input-upload/useUploadOwner.js';
import type { UploadState, UploadWorkflow } from '../input-upload/workflow.js';
import { FolderPicker } from '../suites/FolderPicker.js';
import { freeName, samples } from './samples.js';
import type { SampleId } from './samples.js';
import './sample.css';

/** A listed input's name and folder, for the per-folder "Name taken" check. */
export interface ListedInput {
  readonly name: string;
  readonly folderId: string;
}
interface SampleProps {
  workspace: Workspace;
  /** Inputs on the listed inventory page. */
  inputs: readonly ListedInput[];
  /** True when the listed page is the whole inventory, so the name check is exact. */
  complete: boolean;
  onClose: () => void;
}

/** Add a sample file (and / Name taken): a generated file through the normal upload. */
export function AddSampleFile(props: SampleProps) {
  const api = useApi();
  const transfers = useInputTransfers();
  if (!transfers) return null;
  return (
    <SampleScope key={inputScopeKey(props.workspace, api, transfers)} {...props} api={api} transfers={transfers} />
  );
}

/** Names already listed in the chosen folder. */
function namesIn(inputs: readonly ListedInput[], folderId: string): ReadonlySet<string> {
  const folder = folderId.toLowerCase();
  return new Set(inputs.filter((input) => input.folderId.toLowerCase() === folder).map((input) => input.name));
}

function SampleScope({
  workspace,
  inputs,
  complete,
  onClose,
  api,
  transfers,
}: SampleProps & { api: ApiClient; transfers: InputTransferClient }) {
  const [choice, setChoice] = useState<SampleId>('users');
  const sample = samples.find((item) => item.id === choice)!;
  const [name, setName] = useState(sample.name);
  const [folderId, setFolderId] = useState(workspace.rootFolderId);
  const [folder, setFolder] = useState<Folder | null>(null);
  const onSelected = useCallback((selected: Folder | null) => setFolder(selected), []);
  const { state, workflow } = useUploadOwner(api, transfers, workspace);
  const taken = namesIn(inputs, folderId);
  const trimmed = name.trim();
  const nameTaken = !state.retained && taken.has(trimmed);
  const folderName = folderId === workspace.rootFolderId ? workspace.name : (folder?.name ?? 'This folder');
  const add = () => {
    if (!trimmed || nameTaken) return;
    const type = trimmed.endsWith('.json') ? 'application/json' : 'text/csv';
    workflow.current?.start(new File([sample.content()], trimmed, { type }), trimmed, folderId);
  };
  return (
    <Dialog
      title="Add a sample file"
      onClose={onClose}
      dismissible={!state.busy}
      description="Generated in this browser, then uploaded like any other file. Use it to try a suite before you have real data."
      actions={
        <>
          <Button variant="text" disabled={state.busy} onClick={onClose}>
            {state.phase === 'complete' ? 'Close' : 'Cancel'}
          </Button>
          {!state.retained && (
            <Button variant="primary" disabled={!trimmed || nameTaken} onClick={add}>
              Add sample
            </Button>
          )}
        </>
      }
    >
      <SampleChoices
        choice={choice}
        disabled={state.retained}
        choose={(id, sampleName) => {
          setChoice(id);
          setName(sampleName);
        }}
      />
      <SampleName
        name={name}
        setName={setName}
        disabled={state.retained}
        taken={nameTaken ? { folderName, names: taken } : null}
        complete={complete}
      />
      {!state.retained && (
        <FolderPicker
          workspace={workspace}
          selected={folderId}
          choose={setFolderId}
          onSelected={onSelected}
          label="Folder"
          hint=""
          relative
        />
      )}
      <SampleProgress state={state} workflow={workflow.current} />
    </Dialog>
  );
}

/** The Name field; when the name is taken in the chosen folder, the error names the folder and a free name is offered. */
function SampleName({
  name,
  setName,
  disabled,
  taken,
  complete,
}: {
  name: string;
  setName: (name: string) => void;
  disabled: boolean;
  taken: { folderName: string; names: ReadonlySet<string> } | null;
  complete: boolean;
}) {
  const trimmed = name.trim();
  const free = taken ? freeName(trimmed, taken.names) : null;
  return (
    <>
      <TextInput
        label="Name"
        value={name}
        maxLength={128}
        disabled={disabled}
        onChange={(event) => setName(event.target.value)}
        error={taken ? `${taken.folderName} already has a file called ${trimmed}. Choose another name.` : undefined}
        hint={
          taken
            ? undefined
            : `Must be unique in the folder.${complete ? '' : ' Only names on the listed page are checked.'}`
        }
      />
      {free && (
        <Button size="sm" variant="text" onClick={() => setName(free)}>
          Use {free}
        </Button>
      )}
    </>
  );
}

function SampleChoices({
  choice,
  disabled,
  choose,
}: {
  choice: SampleId;
  disabled: boolean;
  choose: (id: SampleId, name: string) => void;
}) {
  return (
    <fieldset className="sample-choices" disabled={disabled}>
      <legend className="sr-only">Sample</legend>
      {samples.map((item) => (
        <label key={item.id} className="sample-choice">
          <input
            type="radio"
            name="sample"
            value={item.id}
            checked={choice === item.id}
            onChange={() => choose(item.id, item.name)}
          />
          <span>
            <strong>{item.name}</strong>
            <span className="sample-description">{item.summary}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function SampleProgress({ state, workflow }: { state: UploadState; workflow: UploadWorkflow | null }) {
  return (
    <div className="sample-progress" aria-live="polite">
      {state.message && <p role="status">{state.message}</p>}
      {state.busy ? (
        <Button size="sm" onClick={() => workflow?.cancel()}>
          Cancel upload
        </Button>
      ) : (
        <div className="actions">
          <UploadRecoveryActions state={state} run={(action) => void workflow?.run(action)} />
        </div>
      )}
    </div>
  );
}
