import { Button } from '../../components/Button.js';
import type { UploadAction, UploadState } from './workflow.js';

/** Explicit recovery buttons; with `primary`, the step that moves the draft forward is the primary button. */
export function UploadRecoveryActions({
  state,
  run,
  primary = false,
}: {
  state: UploadState;
  run: (action: UploadAction) => void;
  primary?: boolean;
}) {
  const forward = primary ? 'primary' : 'secondary';
  return (
    <>
      {(state.record || state.phase === 'refresh') && (
        <Button onClick={() => run('refresh')}>Refresh upload status</Button>
      )}
      {state.phase === 'prepare' && (
        <Button variant={forward} onClick={() => run('prepare')}>
          Retry preparation
        </Button>
      )}
      {state.phase === 'replay-create' && (
        <Button variant={forward} onClick={() => run('replay-create')}>
          Replay identical create
        </Button>
      )}
      {state.phase === 'resume' && (
        <Button variant={forward} onClick={() => run('resume')}>
          Resume upload
        </Button>
      )}
      {state.phase === 'replay-seal' && (
        <Button variant={forward} onClick={() => run('replay-seal')}>
          Replay identical seal
        </Button>
      )}
    </>
  );
}
