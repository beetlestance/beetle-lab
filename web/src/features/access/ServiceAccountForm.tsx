import { useState } from 'react';
import type { ServiceAccount } from '@beetle/contracts/api';
import { useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { TextInput } from '../../components/Fields.js';
import { useToast } from '../../components/Toast.js';
import { useAccessAction } from './useAccessAction.js';

export type ServiceAccountDraft =
  { kind: 'create'; name?: string; subject?: string; clientId?: string } | { kind: 'edit'; account: ServiceAccount };

const refresh = [queryKeys.serviceAccounts, queryKeys.seenMachines] as const;

function initialFields(draft: ServiceAccountDraft) {
  if (draft.kind === 'edit')
    return { name: draft.account.name, description: draft.account.description, subject: '', clientId: '' };
  return { name: draft.name ?? '', description: '', subject: draft.subject ?? '', clientId: draft.clientId ?? '' };
}

function useServiceAccountForm(draft: ServiceAccountDraft, onClose: () => void) {
  const api = useApi();
  const toast = useToast();
  const action = useAccessAction(refresh);
  const editing = draft.kind === 'edit' ? draft.account : null;
  const [fields, setFields] = useState(() => initialFields(draft));
  const set = (name: keyof typeof fields) => (value: string) => setFields((current) => ({ ...current, [name]: value }));
  const name = fields.name.trim();
  const subject = fields.subject.trim();
  const clientId = fields.clientId.trim();
  const description = fields.description.trim();
  const ready = name !== '' && (editing !== null || subject !== '' || clientId !== '');
  const save = () => {
    const call = () =>
      editing
        ? api.patchServiceAccount({ params: { serviceAccountId: editing.id }, body: { name, description } })
        : api.createServiceAccount({
            body: { name, description, ...(subject ? { subject } : {}), ...(clientId ? { clientId } : {}) },
          });
    void action.run(call).then((done) => {
      if (!done) return;
      toast.show(editing ? `${name} is saved.` : `${name} is registered.`);
      onClose();
    });
  };
  return { editing, fields, set, ready, save, action };
}

/** Register a service account of the identity provider, or rename and describe a registered one. */
export function ServiceAccountForm({ draft, onClose }: { draft: ServiceAccountDraft; onClose: () => void }) {
  const { editing, fields, set, ready, save, action } = useServiceAccountForm(draft, onClose);
  return (
    <Dialog
      title={editing ? `Edit ${editing.name}` : 'Register a service account'}
      onClose={onClose}
      dismissible={!action.busy}
      description={
        editing
          ? 'The subject and client id cannot change. Delete and register again to use another identity.'
          : 'Register the machine identity your provider issues tokens for. Give its subject (the token’s sub), its client id, or both.'
      }
      actions={
        <>
          <Button variant="text" disabled={action.busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!ready} loading={action.busy} loadingLabel="Saving…" onClick={save}>
            {editing ? 'Save' : 'Register'}
          </Button>
        </>
      }
    >
      <div className="access-form">
        <TextInput
          label="Name"
          value={fields.name}
          maxLength={128}
          onChange={(event) => set('name')(event.target.value)}
        />
        <TextInput
          label="Description"
          value={fields.description}
          maxLength={512}
          hint="What uses it, for the next administrator."
          onChange={(event) => set('description')(event.target.value)}
        />
        {!editing && <IdentityFields subject={fields.subject} clientId={fields.clientId} set={set} />}
        {action.failure && <Banner tone="danger">{action.failure}</Banner>}
      </div>
    </Dialog>
  );
}

function IdentityFields({
  subject,
  clientId,
  set,
}: {
  subject: string;
  clientId: string;
  set: (name: 'subject' | 'clientId') => (value: string) => void;
}) {
  return (
    <>
      <TextInput
        label="Subject (sub)"
        value={subject}
        maxLength={255}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => set('subject')(event.target.value)}
      />
      <TextInput
        label="Client id (azp or client_id)"
        value={clientId}
        maxLength={255}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => set('clientId')(event.target.value)}
      />
    </>
  );
}
