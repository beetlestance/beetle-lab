import { useState } from 'react';
import type { ReactNode } from 'react';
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
import { ScrollList } from './scroll-list.js';
import { readStagingUploads } from './staging.js';
import type { StagingUploads as StagingUploadsRead } from './staging.js';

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

/** Over this many uploads the list opens in a dialog ("Review 37 uploads") instead of inline. */
export const INLINE_MAX = 8;

/**
 * The staging uploads the drain waits for, by workspace, each with Discard after a
 * confirmation: inline in a bounded scroll region, or in a dialog when there are many.
 * Read when shown and again after every discard.
 */
export function StagingUploads() {
  const api = useApi();
  const query = useQuery({ queryKey: stagingKey, queryFn: ({ signal }) => readStagingUploads(api, signal) });
  const { busy, outcome, discard } = useDiscard();
  const [asking, setAsking] = useState<InputRecord | null>(null);
  const [reviewing, setReviewing] = useState(false);
  if (!query.isSuccess)
    return (
      <p className="upgrade-staging-note">
        {query.isError ? 'The unfinished uploads could not be listed.' : 'Finding the unfinished uploads…'}
      </p>
    );
  const { groups, truncated } = query.data;
  const total = groups.reduce((sum, group) => sum + group.inputs.length, 0);
  // From the review dialog, the confirmation replaces it rather than stacking a second dialog.
  const ask = (input: InputRecord) => {
    setReviewing(false);
    setAsking(input);
  };
  const list = <Groups groups={groups} busy={busy} ask={ask} />;
  return (
    <div className="upgrade-staging">
      <Listing total={total} workspaces={groups.length} review={() => setReviewing(true)}>
        {list}
      </Listing>
      {truncated && <p className="upgrade-staging-note">Only the first pages of each list were read.</p>}
      {outcome && <p role="alert">{outcome}</p>}
      {reviewing && (
        <Dialog
          title={`Unfinished uploads (${total.toLocaleString()})`}
          onClose={() => setReviewing(false)}
          actions={<Button onClick={() => setReviewing(false)}>Close</Button>}
        >
          <ScrollList label="Unfinished uploads" total={total} tall>
            {list}
          </ScrollList>
        </Dialog>
      )}
      {asking && <ConfirmDiscard input={asking} close={() => setAsking(null)} discard={() => void discard(asking)} />}
    </div>
  );
}

/** None, inline in a bounded region, or (over INLINE_MAX) a prompt to review them in a dialog. */
function Listing(props: { total: number; workspaces: number; review: () => void; children: ReactNode }) {
  if (props.total === 0) return <p className="upgrade-staging-note">No upload is still staging.</p>;
  if (props.total > INLINE_MAX)
    return <ReviewPrompt total={props.total} workspaces={props.workspaces} open={props.review} />;
  return (
    <ScrollList label="Unfinished uploads" total={props.total}>
      {props.children}
    </ScrollList>
  );
}

/** "40 uploads in 6 workspaces." with Review, for lists too long to show inline. */
function ReviewPrompt({ total, workspaces, open }: { total: number; workspaces: number; open: () => void }) {
  return (
    <div className="upgrade-staging-review">
      <p>
        {total.toLocaleString()} uploads in {workspaces.toLocaleString()}{' '}
        {workspaces === 1 ? 'workspace' : 'workspaces'}.
      </p>
      <Button size="sm" onClick={open}>
        Review {total.toLocaleString()} uploads
      </Button>
    </div>
  );
}

function Groups({
  groups,
  busy,
  ask,
}: {
  groups: StagingUploadsRead['groups'];
  busy: string | null;
  ask: (input: InputRecord) => void;
}) {
  return (
    <div className="upgrade-staging-groups">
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
                <Button size="sm" disabled={busy !== null} onClick={() => ask(input)}>
                  {busy === input.id ? 'Discarding…' : 'Discard…'} <span className="sr-only">{input.name}</span>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ))}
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
