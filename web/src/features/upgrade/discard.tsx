import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { ApiClientFailure, InputRecord } from '@beetle/contracts/api';
import { errorMessage, unknownOutcome, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { useToast } from '../../components/Toast.js';
import { size } from './model.js';
import { readStagingUploads } from './staging.js';

const stagingKey = [...queryKeys.upgradeStatus, 'staging'] as const;

/** "37% of 6.4 MB received": how far the upload got before it stopped. */
export function receivedText(input: InputRecord): string {
  const percent = input.bytes === 0 ? 0 : Math.floor((input.offset * 100) / input.bytes);
  return `${percent}% of ${size(input.bytes)} received`;
}

/** What one discard came to; the 409 and 503 refusals each say why nothing was discarded. */
export function discardText(name: string, failure: ApiClientFailure | null): string {
  if (!failure) return `Discarded “${name}”. The upgrade no longer waits for it.`;
  const code = failure.protocol?.code;
  if (code === 'conflict')
    return `“${name}” changed since this list was read; it may have finished uploading. Nothing was discarded. The list is current again.`;
  if (code === 'upgrade_pending')
    return `“${name}” cannot be discarded now: only an upload still staging can be, and nothing can once the host has set the upgrade pause. Nothing was discarded.`;
  if (unknownOutcome(failure)) return `Whether “${name}” was discarded is unknown. The list was read again; check it.`;
  return errorMessage(failure);
}

function useDiscard() {
  const api = useApi();
  const client = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const discard = async (input: InputRecord) => {
    setBusy(input.id);
    setOutcome(null);
    const { organizationId, workspaceId } = input.scope;
    const reply = await api
      .deleteInput({
        params: { organizationId, workspaceId, inputId: input.id },
        body: { scope: input.scope, requestId: crypto.randomUUID(), expectedVersion: input.version },
      })
      .catch(() => ({ ok: false as const, error: { kind: 'transport' as const } }));
    setBusy(null);
    // A discard that leaves nothing staging takes this list away with the reason, so success is a toast.
    if (reply.ok) toast.show(discardText(input.name, null));
    else setOutcome(discardText(input.name, reply.error));
    void client.invalidateQueries({ queryKey: queryKeys.upgradeStatus });
  };
  return { busy, outcome, discard };
}

/**
 * The staging uploads the drain waits for, by workspace, each with Discard after a
 * confirmation. Read when shown and again after every discard.
 */
export function StagingUploads() {
  const api = useApi();
  const query = useQuery({ queryKey: stagingKey, queryFn: ({ signal }) => readStagingUploads(api, signal) });
  const { busy, outcome, discard } = useDiscard();
  const [asking, setAsking] = useState<InputRecord | null>(null);
  if (query.isPending) return <p className="upgrade-staging-note">Finding the unfinished uploads…</p>;
  if (query.isError) return <p className="upgrade-staging-note">The unfinished uploads could not be listed.</p>;
  const { groups, truncated } = query.data;
  return (
    <div className="upgrade-staging">
      {groups.map(({ organization, workspace, inputs }) => (
        <section key={workspace.id} aria-label={`Unfinished uploads in ${workspace.name}`}>
          <Link to={routes.inputs(organization.id, workspace.id)}>
            {organization.name} / {workspace.name}
          </Link>
          <ul>
            {inputs.map((input) => (
              <li key={input.id}>
                <span>
                  {input.name} · {receivedText(input)}
                </span>
                <Button size="sm" disabled={busy !== null} onClick={() => setAsking(input)}>
                  {busy === input.id ? 'Discarding…' : 'Discard…'} <span className="sr-only">{input.name}</span>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {groups.length === 0 && <p className="upgrade-staging-note">No upload is still staging.</p>}
      {truncated && <p className="upgrade-staging-note">Only the first pages of each list were read.</p>}
      {outcome && <p role="alert">{outcome}</p>}
      {asking && <ConfirmDiscard input={asking} close={() => setAsking(null)} discard={() => void discard(asking)} />}
    </div>
  );
}

function ConfirmDiscard({ input, close, discard }: { input: InputRecord; close: () => void; discard: () => void }) {
  return (
    <Dialog
      title="Discard this upload"
      onClose={close}
      actions={
        <>
          <Button onClick={close}>Keep it</Button>
          <Button
            variant="danger"
            onClick={() => {
              close();
              discard();
            }}
          >
            Discard upload
          </Button>
        </>
      }
    >
      <p>
        “{input.name}” never finished uploading. Discarding removes the partial file; upload it again after the upgrade
        if you still need it.
      </p>
    </Dialog>
  );
}
