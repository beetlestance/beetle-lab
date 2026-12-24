import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { WorkspaceEnvironment, WorkspaceScope } from '@beetle/contracts/api';
import { useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { useToast } from '../../components/Toast.js';
import { useWrite } from '../suites/useWrite.js';
import { envProblems } from './envText.js';
import type { Row } from './RowList.js';
import { SaveDialog } from './SaveDialog.js';
import { secretRowProblems, secretRows, SecretRows, secretsOf } from './SecretRows.js';
import { ValuesField } from './ValuesField.js';

type Draft = { values: string; secrets: Row[] };

function useSave(scope: WorkspaceScope, item: WorkspaceEnvironment) {
  const api = useApi();
  const client = useQueryClient();
  const { organizationId, workspaceId } = scope;
  return useWrite<Draft & { requestId: string }, unknown>(
    ({ requestId, values, secrets }, signal) =>
      api.putWorkspaceValues({
        params: { organizationId, workspaceId, environmentId: item.environment.id },
        body: { scope, requestId, expectedVersion: item.valuesVersion, values, secrets: secretsOf(secrets) },
        signal,
      }),
    () => client.invalidateQueries({ queryKey: queryKeys.workspace(organizationId, workspaceId) }),
  );
}
/** What one workspace sets for an environment, over the organisation's. */
export function WorkspaceValuesDialog({
  scope,
  item,
  close,
}: {
  scope: WorkspaceScope;
  item: WorkspaceEnvironment;
  close: () => void;
}) {
  const toast = useToast();
  const [draft, setDraft] = useState<Draft>(() => ({ values: item.values, secrets: secretRows(item.secrets) }));
  const [errors, setErrors] = useState<string[]>([]);
  const write = useSave(scope, item);
  const { name, values, secrets } = item.environment;
  useEffect(() => {
    if (!write.value) return;
    toast.show(`Values for ${name} are saved.`);
    close();
  }, [write.value]);
  const change = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    write.newIntent();
  };
  function save() {
    const found = [...envProblems(draft.values), ...secretRowProblems(draft.secrets)].slice(0, 8);
    setErrors(found);
    if (!found.length) void write.submit({ ...draft, requestId: crypto.randomUUID() });
  }
  return (
    <SaveDialog
      title={`Workspace values for ${name}`}
      description="What this workspace sets replaces the organisation’s value of the same name."
      errors={errors}
      write={write}
      save={save}
      close={close}
    >
      <ValuesField
        label="Values"
        value={draft.values}
        change={(next) => change({ values: next })}
        inherited={[{ from: 'organisation', values }]}
      />
      {secrets.length > 0 && (
        <p className="environment-note">
          The organisation has references for {secrets.map((secret) => secret.name).join(', ')}. A row with the same
          name here replaces one.
        </p>
      )}
      <SecretRows rows={draft.secrets} change={(next) => change({ secrets: next })} />
    </SaveDialog>
  );
}
