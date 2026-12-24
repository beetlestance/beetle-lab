import type { ReactNode } from 'react';
import type { ApiClientFailure } from '@beetle/contracts/api';
import { errorMessage } from '../../app/api.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';

function refusalText(failure: ApiClientFailure) {
  const fields = failure.protocol?.fields ?? [];
  if (fields.some((field) => field.path === '/name' && field.code === 'conflict'))
    return 'Another environment in this organisation already has this name.';
  if (failure.protocol?.code === 'conflict') return 'This was changed meanwhile. Close and open it again.';
  const named = fields.map((field) => field.path.slice(1).replaceAll('/', ' ')).join(', ');
  return named ? `${errorMessage(failure)} Check: ${named}.` : errorMessage(failure);
}
type Write = { pending: boolean; unknown: boolean; failure: ApiClientFailure | null; replay: () => void };
/** The frame every environment form shares: its errors, the server's refusal and the save buttons. */
export function SaveDialog({
  title,
  description,
  errors,
  write,
  save,
  close,
  children,
}: {
  title: string;
  description: ReactNode;
  errors: readonly string[];
  write: Write;
  save: () => void;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      className="environment-dialog"
      title={title}
      onClose={close}
      dismissible={!write.pending}
      description={description}
      actions={
        <>
          <Button variant="text" disabled={write.pending} onClick={close}>
            Cancel
          </Button>
          {write.unknown && <Button onClick={write.replay}>Retry identical request</Button>}
          <Button
            variant="primary"
            loading={write.pending}
            loadingLabel="Saving…"
            disabled={write.unknown}
            onClick={save}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="environment-form">{children}</div>
      {errors.length > 0 && (
        <Banner tone="danger">
          <ul className="environment-errors">
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </Banner>
      )}
      {write.failure && <Banner tone="danger">{refusalText(write.failure)}</Banner>}
    </Dialog>
  );
}
