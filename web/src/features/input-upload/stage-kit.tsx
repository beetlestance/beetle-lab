import type { ReactNode } from 'react';
import type { Workspace } from '@beetle/contracts/api';
import { Button } from '../../components/Button.js';
import { UploadRecoveryActions } from './recovery.js';
import type { UploadState, UploadWorkflow } from './workflow.js';

/** One board of the upload dialog: its title, lede, contents and buttons. */
export interface StageView {
  readonly title: string;
  readonly description?: ReactNode;
  readonly body?: ReactNode;
  readonly actions: ReactNode;
}

export interface StageContext {
  readonly workspace: Workspace;
  readonly state: UploadState;
  readonly workflow: UploadWorkflow | null;
  readonly file: File | undefined;
  /** The name the draft was started with, else the chosen file's name. */
  readonly label: string;
  /** Name field and destination folder, shown once a file is chosen. */
  readonly form: ReactNode;
  readonly formId: string;
  readonly canSubmit: boolean;
  readonly open: () => void;
  readonly pick: (file: File) => void;
  readonly discard: () => void;
  readonly close: (() => void) | undefined;
  readonly openInput: ((id: string) => void) | undefined;
}

export const retainedNote =
  'A partial backend input can remain after cancellation, departure, or clearing this browser draft.';

export function Message({ state }: { state: UploadState }) {
  return state.message ? (
    <p className="upload-note" role="status">
      {state.message}
    </p>
  ) : null;
}

export function Recovery({ context, primary = false }: { context: StageContext; primary?: boolean }) {
  return (
    <UploadRecoveryActions
      state={context.state}
      primary={primary}
      run={(action) => void context.workflow?.run(action)}
    />
  );
}

export function CloseButton({ context, label = 'Close' }: { context: StageContext; label?: string }) {
  return context.close ? (
    <Button variant="text" onClick={context.close}>
      {label}
    </Button>
  ) : null;
}

export function DiscardButton({ context }: { context: StageContext }) {
  const complete = context.state.phase === 'complete';
  return (
    <Button variant="text" disabled={context.state.busy} onClick={context.discard}>
      {complete ? 'Clear completed draft' : 'Discard browser draft'}
    </Button>
  );
}
