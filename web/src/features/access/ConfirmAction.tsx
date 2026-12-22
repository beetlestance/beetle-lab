import { useState } from 'react';
import type { ReactNode } from 'react';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { TextInput } from '../../components/Fields.js';

/**
 * Confirmation for an access change. `typed` asks for an exact word first (a user's email or
 * name before ownership moves). A refusal stays in the dialog in the server's words.
 */
export function ConfirmAction({
  title,
  children,
  action,
  danger = true,
  typed,
  busy,
  failure,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  action: string;
  danger?: boolean;
  typed?: string | undefined;
  busy: boolean;
  failure: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const ready = !typed || text.trim().toLowerCase() === typed.trim().toLowerCase();
  return (
    <Dialog
      title={title}
      role={danger ? 'alertdialog' : 'dialog'}
      onClose={onClose}
      dismissible={!busy}
      description={children}
      actions={
        <>
          <Button variant="text" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            disabled={!ready}
            loading={busy}
            loadingLabel="Working…"
            onClick={onConfirm}
          >
            {action}
          </Button>
        </>
      }
    >
      {typed && (
        <TextInput
          label={`Type ${typed} to confirm`}
          value={text}
          disabled={busy}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setText(event.target.value)}
        />
      )}
      {failure && <Banner tone="danger">{failure}</Banner>}
    </Dialog>
  );
}
