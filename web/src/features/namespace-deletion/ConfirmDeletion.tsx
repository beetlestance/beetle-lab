import { useState } from 'react';
import { errorMessage, unknownOutcome } from '../../app/api.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { TextInput } from '../../components/Fields.js';
import type { DeletionState, Target } from './useDeletion.js';
import { useDeletion } from './useDeletion.js';
import type { Copy, Mode } from './copy.js';
import { copyFor } from './copy.js';
import { WhatStays } from './Blockers.js';
import { Refusal } from './Refusal.js';
import './deletion.css';

export type { Mode } from './copy.js';

/**
 * Type the exact name to confirm. Beetle owns the refusal (active workspaces, unfinished
 * work, a non-empty folder); Refusal explains it in plain words and lists what it can read.
 */
export function ConfirmDeletion({
  target,
  mode = 'delete',
  onClose,
  onDone,
}: {
  target: Target;
  mode?: Mode;
  onClose: () => void;
  onDone: () => void;
}) {
  const [typed, setTyped] = useState('');
  const deletion = useDeletion(target, onDone);
  const { state } = deletion;
  const copy = copyFor(target, mode);
  const unknown = state.phase === 'failed' && unknownOutcome(state.failure);
  if (state.phase === 'failed' && !unknown)
    return <Refusal target={target} mode={mode} copy={copy} failure={state.failure} onClose={onClose} />;
  return (
    <Dialog
      title={copy.title}
      role="alertdialog"
      onClose={onClose}
      dismissible={state.phase !== 'pending'}
      description={copy.body}
      actions={
        <Actions copy={copy} state={state} ready={typed === target.entity.name} deletion={deletion} onClose={onClose} />
      }
    >
      {target.kind === 'workspace' && mode === 'delete' && <WhatStays workspace={target.entity} />}
      <TextInput
        label={`Type ${target.entity.name} to confirm`}
        value={typed}
        disabled={state.phase === 'pending' || unknown}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => setTyped(event.target.value)}
      />
      {unknown && (
        <Banner tone="danger" title="Beetle did not confirm this.">
          <p>{errorMessage(state.failure)}</p>
          <p>It may already be done. Retry sends the identical request.</p>
        </Banner>
      )}
    </Dialog>
  );
}

function Actions({
  copy,
  state,
  ready,
  deletion,
  onClose,
}: {
  copy: Copy;
  state: DeletionState;
  ready: boolean;
  deletion: ReturnType<typeof useDeletion>;
  onClose: () => void;
}) {
  const pending = state.phase === 'pending';
  return (
    <>
      <Button variant="text" disabled={pending} onClick={onClose}>
        {copy.cancel}
      </Button>
      {state.phase === 'failed' ? (
        <Button variant="danger" onClick={deletion.replay}>
          Retry identical request
        </Button>
      ) : (
        <Button variant="danger" disabled={!ready} loading={pending} loadingLabel="Working…" onClick={deletion.confirm}>
          {copy.action}
        </Button>
      )}
    </>
  );
}
