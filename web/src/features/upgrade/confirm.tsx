import { useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';

/** A confirmation before an upgrade action; Keep as is closes it without acting. */
export function Confirm(props: {
  title: string;
  confirm: string;
  close: () => void;
  act: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      title={props.title}
      onClose={props.close}
      actions={
        <>
          <Button onClick={props.close}>Keep as is</Button>
          <Button
            variant="primary"
            onClick={() => {
              props.close();
              props.act();
            }}
          >
            {props.confirm}
          </Button>
        </>
      }
    >
      {props.children}
    </Dialog>
  );
}

/** Activate… and its confirmation, for the fenced operation. */
export function ActivateButton({ activate, busy }: { activate: () => void; busy: boolean }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button size="sm" variant="primary" disabled={busy} onClick={() => setAsking(true)}>
        Activate…
      </Button>
      {asking && (
        <Confirm title="Activate this release" confirm="Activate" close={() => setAsking(false)} act={activate}>
          <p>New work opens on this release at once. After activation the backup can no longer be rolled back.</p>
          <p>Setup records the activation on the host the next time the services start.</p>
        </Confirm>
      )}
    </>
  );
}
