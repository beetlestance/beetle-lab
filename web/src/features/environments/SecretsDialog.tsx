import { useState } from 'react';
import type { FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Environment, SecretList, SecretSummary, WorkspaceScope } from '@beetle/contracts/api';
import { useAdminLocked } from '../../app/access.js';
import { errorMessage, readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Badge } from '../../components/Badge.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { Select, TextInput } from '../../components/Fields.js';
import { QueryState } from '../../components/QueryState.js';
import { useWrite } from '../suites/useWrite.js';

type Level = SecretSummary['level'];
interface Target {
  environment: Environment;
  /** Set on a workspace's page; its secrets replace the organisation's of the same name. */
  workspace?: WorkspaceScope | undefined;
}
const levelText: Record<Level, string> = { organization: 'Organisation', workspace: 'Workspace', person: 'Yours' };
const identifier = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

function useSecrets({ environment, workspace }: Target) {
  const api = useApi();
  const client = useQueryClient();
  const organizationId = environment.scope.organizationId;
  const environmentId = environment.id;
  const key = [...queryKeys.organization(organizationId), 'secrets', environmentId, workspace?.workspaceId ?? ''];
  const list = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      readResult(
        workspace
          ? api.listWorkspaceSecrets({
              params: { organizationId, workspaceId: workspace.workspaceId, environmentId },
              signal,
            })
          : api.listEnvironmentSecrets({ params: { organizationId, environmentId }, signal }),
      ),
  });
  return { list, refresh: () => client.invalidateQueries({ queryKey: key }) };
}
type Change = { level: Level; name: string; expectedVersion: number };
type Value = { value: string; destination: string };

/** One request per level: the route says whose secret it is. */
function useChanges({ environment, workspace }: Target, refresh: () => Promise<unknown>) {
  const api = useApi();
  const scope = environment.scope;
  const params = (name: string) => ({
    organizationId: scope.organizationId,
    environmentId: environment.id,
    secretName: name,
  });
  const set = useWrite<Change & Value, SecretSummary>(
    ({ level, name, expectedVersion, value, destination }, signal) => {
      const body = { scope, value, destination, expectedVersion };
      if (level === 'person') return api.setLocalSecret({ params: params(name), body, signal });
      if (level === 'organization') return api.setEnvironmentSecret({ params: params(name), body, signal });
      return api.setWorkspaceSecret({
        params: { ...params(name), workspaceId: workspace!.workspaceId },
        body: { ...body, scope: workspace! },
        signal,
      });
    },
    refresh,
  );
  const remove = useWrite<Change, SecretSummary>(({ level, name, expectedVersion }, signal) => {
    const body = { scope, expectedVersion };
    if (level === 'person') return api.deleteLocalSecret({ params: params(name), body, signal });
    if (level === 'organization') return api.deleteEnvironmentSecret({ params: params(name), body, signal });
    return api.deleteWorkspaceSecret({
      params: { ...params(name), workspaceId: workspace!.workspaceId },
      body: { ...body, scope: workspace! },
      signal,
    });
  }, refresh);
  return { set, remove };
}

function Line({
  secret,
  editable,
  replace,
  remove,
}: {
  secret: SecretSummary;
  editable: boolean;
  replace: () => void;
  remove: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const label = `${secret.name} (${levelText[secret.level]})`;
  return (
    <li className="secret-line">
      <div>
        <span className="environment-name">{secret.name}</span>
        <Badge>{levelText[secret.level]}</Badge>
        {!secret.readable && <Badge tone="fail">Cannot be read: set it again</Badge>}
      </div>
      <code>{secret.destination}</code>
      <small>
        Set {new Date(secret.updatedAt).toLocaleString()}
        {secret.updatedBy ? ` by ${secret.updatedBy}` : ''}
      </small>
      {editable && (
        <div className="secret-actions">
          <Button variant="text" size="sm" aria-label={`Replace ${label}`} onClick={replace}>
            Replace
          </Button>
          <Button
            variant={confirm ? 'danger' : 'text'}
            size="sm"
            aria-label={`${confirm ? 'Confirm deleting' : 'Delete'} ${label}`}
            onClick={() => (confirm ? remove() : setConfirm(true))}
          >
            {confirm ? 'Confirm delete' : 'Delete'}
          </Button>
        </div>
      )}
    </li>
  );
}
type Draft = { level: Level; name: string; destination: string; value: string };

function problemWith({ name, destination, value }: Draft): string | null {
  if (!identifier.test(name)) return 'The name takes letters, digits, _ and -.';
  if (!/^https?:\/\/[^/?#@\s]+\/?$/i.test(destination))
    return 'The allowed destination is a scheme, host and port, such as https://api.example.test.';
  return value ? null : 'Enter the value.';
}
/** The field holds one line, so the browser drops line breaks from a paste. Say so; never repeat what was pasted. */
function pasteWarning(text: string): string | null {
  if (/[\r\n]$/.test(text))
    return 'What you pasted ended with a line break, which this field left out. If the value needs it, set it through the API.';
  return /[\r\n]/.test(text)
    ? 'What you pasted had line breaks, which this field left out. To keep them, set the value through the API.'
    : null;
}
function SecretForm({
  levels,
  draft,
  change,
  save,
  pending,
  replacing,
}: {
  levels: readonly Level[];
  draft: Draft;
  change: (patch: Partial<Draft>) => void;
  save: () => void;
  pending: boolean;
  replacing: boolean;
}) {
  const [pasted, setPasted] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setPasted(null);
    save();
  };
  return (
    <form className="environment-form" onSubmit={submit}>
      {levels.length > 1 && (
        <Select label="Whose" value={draft.level} onChange={(event) => change({ level: event.target.value as Level })}>
          {levels.map((level) => (
            <option key={level} value={level}>
              {levelText[level]}
            </option>
          ))}
        </Select>
      )}
      <TextInput
        label="Name"
        hint="A suite uses it as {{secret.NAME}} in a header or a body."
        maxLength={64}
        autoComplete="off"
        value={draft.name}
        onChange={(event) => change({ name: event.target.value })}
      />
      <TextInput
        label="Allowed destination"
        hint="Scheme, host and port. The value is sent nowhere else."
        maxLength={200}
        autoComplete="off"
        value={draft.destination}
        onChange={(event) => change({ destination: event.target.value })}
      />
      <TextInput
        label="Value"
        hint="It cannot be read back after you save it."
        type="password"
        autoComplete="new-password"
        maxLength={16384}
        value={draft.value}
        onChange={(event) => change({ value: event.target.value })}
        onPaste={(event) => setPasted(pasteWarning(event.clipboardData.getData('text')))}
      />
      {pasted && <Banner tone="warning">{pasted}</Banner>}
      <Button type="submit" variant="primary" loading={pending} loadingLabel="Saving…">
        {replacing ? 'Replace secret' : 'Add secret'}
      </Button>
    </form>
  );
}
function Stored(props: {
  items: SecretList['items'];
  levels: readonly Level[];
  replace: (secret: SecretList['items'][number]) => void;
  remove: (secret: SecretList['items'][number]) => void;
}) {
  if (!props.items.length) return <p className="environment-note">No secrets yet.</p>;
  return (
    <ul className="secret-list">
      {props.items.map((secret) => (
        <Line
          key={`${secret.level}/${secret.name}`}
          secret={secret}
          editable={props.levels.includes(secret.level)}
          replace={() => props.replace(secret)}
          remove={() => props.remove(secret)}
        />
      ))}
    </ul>
  );
}
/** Where this person may set a secret here: the shared level if they administer it, their own in local only. */
function levelsFor(target: Target, locked: boolean): Level[] {
  const shared: Level = target.workspace ? 'workspace' : 'organization';
  return [...(locked ? [] : [shared]), ...(target.environment.type === 'local' ? ['person' as const] : [])];
}
function Contents({ target, data, refresh }: { target: Target; data: SecretList; refresh: () => Promise<unknown> }) {
  const locked = useAdminLocked();
  const levels = levelsFor(target, locked);
  const blank = { level: levels[0] ?? 'person', name: '', destination: '', value: '' };
  const [draft, setDraft] = useState<Draft>(blank);
  const [error, setError] = useState<string | null>(null);
  const changes = useChanges(target, refresh);
  const versionOf = (level: Level, name: string) =>
    data.items.find((item) => item.level === level && item.name === name)?.version ?? 0;
  const change = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  async function save() {
    const found = problemWith(draft);
    setError(found);
    if (found) return;
    await changes.set.submit({ ...draft, expectedVersion: versionOf(draft.level, draft.name) });
    change({ value: '' });
  }
  const failure = changes.set.failure ?? changes.remove.failure;
  return (
    <>
      {!data.available && (
        <Banner tone="danger">{data.problem}. Secrets cannot be set or used until it is back.</Banner>
      )}
      <Stored
        items={data.items}
        levels={levels}
        replace={(secret) => setDraft({ ...secret, value: '' })}
        remove={(secret) =>
          void changes.remove.submit({ level: secret.level, name: secret.name, expectedVersion: secret.version })
        }
      />
      {levels.length > 0 && data.available && (
        <SecretForm
          levels={levels}
          draft={draft}
          change={change}
          save={() => void save()}
          pending={changes.set.pending}
          replacing={versionOf(draft.level, draft.name) > 0}
        />
      )}
      {error && <Banner tone="danger">{error}</Banner>}
      {failure && <Banner tone="danger">{errorMessage(failure)}</Banner>}
    </>
  );
}
/** The secrets of one environment: names and destinations are shown, values only ever written. */
export function SecretsDialog({ environment, workspace, close }: Target & { close: () => void }) {
  const target = { environment, workspace };
  const { list, refresh } = useSecrets(target);
  return (
    <Dialog
      className="environment-dialog"
      title={`Secrets for ${environment.name}`}
      description="A value is encrypted when you save it and is never shown again."
      onClose={close}
      actions={
        <Button variant="text" onClick={close}>
          Close
        </Button>
      }
    >
      <div className="environment-form">
        <QueryState query={list}>{(data) => <Contents target={target} data={data} refresh={refresh} />}</QueryState>
      </div>
    </Dialog>
  );
}
