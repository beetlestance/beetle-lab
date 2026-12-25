import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { SeenMachineIdentity, ServiceAccount } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { Status } from '../../components/Badge.js';
import { Table, Td } from '../../components/Table.js';
import { useToast } from '../../components/Toast.js';
import { ConfirmAction } from './ConfirmAction.js';
import { ProtectedRuns } from './ProtectedRuns.js';
import { when } from './format.js';
import { ServiceAccountForm } from './ServiceAccountForm.js';
import type { ServiceAccountDraft } from './ServiceAccountForm.js';
import { useAccessAction } from './useAccessAction.js';

const columns = [
  { key: 'name', label: 'Service account' },
  { key: 'identity', label: 'Identity' },
  { key: 'status', label: 'Status' },
  { key: 'seen', label: 'Last seen' },
  { key: 'grants', label: 'Roles' },
  { key: 'protected', label: 'Protected environments', numeric: true },
  { key: 'actions', label: <span className="sr-only">Actions</span> },
];

/** Settings / Installation / Service accounts: machine identities of the provider, registered here. */
export function ServiceAccounts() {
  const api = useApi();
  const accounts = useQuery({
    queryKey: queryKeys.serviceAccounts,
    queryFn: ({ signal }) => readResult(api.listServiceAccounts({ signal })),
  });
  const [draft, setDraft] = useState<ServiceAccountDraft | null>(null);
  return (
    <div className="access-view">
      <Explanation />
      <div className="access-toolbar">
        <Button variant="primary" onClick={() => setDraft({ kind: 'create' })}>
          Register service account
        </Button>
      </div>
      <QueryState
        query={accounts}
        loading={<LoadingState variant="table" rows={3} label="Loading service accounts…" />}
      >
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState compact title="No service accounts registered">
              Register one so a script or CI job can call Lab with a token from your identity provider.
            </EmptyState>
          ) : (
            <Table caption="Service accounts" columns={columns} className="access-table" scrollLabel="Service accounts">
              {items.map((account) => (
                <AccountRow key={account.id} account={account} edit={() => setDraft({ kind: 'edit', account })} />
              ))}
            </Table>
          )
        }
      </QueryState>
      <Seen register={(seen) => setDraft(registerFrom(seen))} />
      {draft && <ServiceAccountForm draft={draft} onClose={() => setDraft(null)} />}
    </div>
  );
}

function registerFrom(seen: SeenMachineIdentity): ServiceAccountDraft {
  return {
    kind: 'create',
    name: seen.displayName ?? '',
    subject: seen.subject,
    ...(seen.clientId ? { clientId: seen.clientId } : {}),
  };
}

function Explanation() {
  return (
    <Banner tone="neutral" live={false} title="Your identity provider issues the tokens">
      <p>
        Beetle Lab issues no tokens for service accounts. Create a client with the client-credentials grant in your
        provider (a service account in Keycloak, a machine-to-machine application elsewhere), and send its access token
        as a Bearer token. Lab accepts it when it comes from the configured issuer, carries Lab’s audience, and its
        subject matches a registered service account. Anything else is refused and listed below so you can register it.
        Give one a role on an organization’s Members page, up to Editor and never Admin. It cannot sign in to the
        browser. To let one run a protected environment, choose the environment under Protected runs: anyone who can
        edit suites, AI agents with an edit token included, then decides what CI sends there, and the environment’s rate
        and duration limits cap it.
      </p>
    </Banner>
  );
}

/** Where its roles are held; both kinds count what still exists. */
function heldText({ organizationGrantCount: whole, grantCount: single }: ServiceAccount): string {
  const parts = [
    whole ? `${whole} ${whole === 1 ? 'organization' : 'organizations'}` : '',
    single ? `${single} single ${single === 1 ? 'workspace' : 'workspaces'}` : '',
  ];
  return parts.filter(Boolean).join(', ') || 'No access yet';
}

function AccountRow({ account, edit }: { account: ServiceAccount; edit: () => void }) {
  const api = useApi();
  const toast = useToast();
  const toggle = useAccessAction([queryKeys.serviceAccounts]);
  const [deleting, setDeleting] = useState(false);
  const flip = () =>
    void toggle
      .run(() =>
        api.patchServiceAccount({ params: { serviceAccountId: account.id }, body: { disabled: !account.disabled } }),
      )
      .then((done) => done && toast.show(`${account.name} is ${account.disabled ? 'enabled' : 'disabled'}.`));
  return (
    <tr>
      <th scope="row">
        {account.name}
        {account.description && <small className="access-sub">{account.description}</small>}
        {toggle.failure && <small className="field-error">{toggle.failure}</small>}
      </th>
      <Td data-label="Identity" className="access-identity">
        {account.subject && <span>sub {account.subject}</span>}
        {account.clientId && <span>client {account.clientId}</span>}
      </Td>
      <Td data-label="Status">
        <Status tone={account.disabled ? 'warn' : 'pass'}>{account.disabled ? 'Disabled' : 'Active'}</Status>
      </Td>
      <Td data-label="Last seen" muted>
        {when(account.lastSeenAt)}
      </Td>
      <Td data-label="Roles">{heldText(account)}</Td>
      <Td data-label="Protected environments" numeric>
        {account.protectedEnvironmentIds.length}
      </Td>
      <Td className="access-row-actions">
        <Button size="sm" variant="text" aria-label={`Edit ${account.name}`} onClick={edit}>
          Edit
        </Button>
        <ProtectedRunsButton account={account} />
        <Button
          size="sm"
          variant="text"
          disabled={toggle.busy}
          aria-label={`${account.disabled ? 'Enable' : 'Disable'} ${account.name}`}
          onClick={flip}
        >
          {account.disabled ? 'Enable' : 'Disable'}
        </Button>
        <Button size="sm" variant="text" aria-label={`Delete ${account.name}`} onClick={() => setDeleting(true)}>
          Delete
        </Button>
        {deleting && <DeleteAccount account={account} onClose={() => setDeleting(false)} />}
      </Td>
    </tr>
  );
}

function ProtectedRunsButton({ account }: { account: ServiceAccount }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="text" aria-label={`Protected runs by ${account.name}`} onClick={() => setOpen(true)}>
        Protected runs
      </Button>
      {open && <ProtectedRuns account={account} onClose={() => setOpen(false)} />}
    </>
  );
}

function DeleteAccount({ account, onClose }: { account: ServiceAccount; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const action = useAccessAction([queryKeys.serviceAccounts, queryKeys.seenMachines]);
  const remove = () =>
    void action
      .run(() => api.deleteServiceAccount({ params: { serviceAccountId: account.id }, body: {} }))
      .then((done) => {
        if (!done) return;
        toast.show(`${account.name} is deleted.`);
        onClose();
      });
  return (
    <ConfirmAction
      title={`Delete ${account.name}?`}
      action="Delete"
      busy={action.busy}
      failure={action.failure}
      onConfirm={remove}
      onClose={onClose}
    >
      Its roles are removed and its tokens are refused from now on; its unfinished runs in protected environments are
      cancelled. The provider’s client is not touched. If the client keeps calling, it will show up under “Seen but not
      registered”.
    </ConfirmAction>
  );
}

function Seen({ register }: { register: (seen: SeenMachineIdentity) => void }) {
  const api = useApi();
  const query = useQuery({
    queryKey: queryKeys.seenMachines,
    queryFn: ({ signal }) => readResult(api.listSeenMachineIdentities({ signal })),
  });
  return (
    <section className="access-panel" aria-labelledby="seen-title">
      <h2 id="seen-title">Seen but not registered</h2>
      <p>Machine tokens from your provider that Lab refused because nobody registered them.</p>
      <QueryState query={query}>
        {({ items }) =>
          items.length === 0 ? (
            <p className="access-note">None. Every machine token Lab has seen is registered.</p>
          ) : (
            <Table
              caption="Seen but not registered"
              columns={[
                { key: 'identity', label: 'Identity' },
                { key: 'seen', label: 'First and last seen' },
                { key: 'attempts', label: 'Attempts', numeric: true },
                { key: 'actions', label: <span className="sr-only">Actions</span> },
              ]}
              className="access-table"
              scrollLabel="Seen but not registered"
            >
              {items.map((seen) => (
                <tr key={seen.subject}>
                  <th scope="row">
                    {seen.displayName ?? seen.subject}
                    <small className="access-sub">
                      sub {seen.subject}
                      {seen.clientId ? ` · client ${seen.clientId}` : ''}
                    </small>
                  </th>
                  <Td data-label="First and last seen" muted>
                    {when(seen.firstSeenAt)} to {when(seen.lastSeenAt)}
                  </Td>
                  <Td data-label="Attempts" numeric>
                    {seen.attempts.toLocaleString()}
                  </Td>
                  <Td className="access-row-actions">
                    <Button
                      size="sm"
                      aria-label={`Register ${seen.displayName ?? seen.subject}`}
                      onClick={() => register(seen)}
                    >
                      Register
                    </Button>
                  </Td>
                </tr>
              ))}
            </Table>
          )
        }
      </QueryState>
    </section>
  );
}
