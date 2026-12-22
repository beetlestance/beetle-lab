import type { Run } from '@beetle/contracts/api';
/** Who started the run: the signed-in user or service account, or the administrator name under loopback access. */
export function RunRequester({ run }: { run: Pick<Run, 'requestedBy'> }) {
  return (
    <span title="Who started this run">
      {run.requestedBy ? `by ${run.requestedBy}` : 'requester not recorded'}
    </span>
  );
}
