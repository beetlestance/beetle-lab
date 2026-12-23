import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ApiClientFailure, Environment, WorkspaceScope } from '@beetle/contracts/api';
import { errorMessage, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { useToast } from '../../components/Toast.js';
import { useWrite } from '../suites/useWrite.js';
import { EnvironmentFields } from './EnvironmentFields.js';
import { formOf, settingsOfForm } from './form.js';
import type { Settings } from './form.js';

function refusalText(failure: ApiClientFailure) {
  const fields = failure.protocol?.fields ?? [];
  if (fields.some((field) => field.path === '/name' && field.code === 'conflict'))
    return 'Another environment in this workspace already has this name.';
  const named = fields.map((field) => field.path.slice(1).replaceAll('/', ' ')).join(', ');
  return named ? `${errorMessage(failure)} Check: ${named}.` : errorMessage(failure);
}
function useSave(scope: WorkspaceScope, environment: Environment | null, done: (name: string) => void) {
  const api = useApi();
  const client = useQueryClient();
  const refresh = () =>
    client.invalidateQueries({ queryKey: queryKeys.environments(scope.organizationId, scope.workspaceId) });
  const params = { organizationId: scope.organizationId, workspaceId: scope.workspaceId };
  const write = useWrite<Settings & { requestId: string }, Environment>((settings, signal) => {
    const body = { ...settings, scope };
    return environment
      ? api.updateEnvironment({
          params: { ...params, environmentId: environment.id },
          body: { ...body, expectedVersion: environment.version },
          signal,
        })
      : api.createEnvironment({ params, body, signal });
  }, refresh);
  useEffect(() => {
    if (write.value) done(write.value.name);
  }, [write.value]);
  return write;
}
/** Create or change one environment. */
export function EnvironmentDialog({
  scope,
  environment,
  services,
  close,
}: {
  scope: WorkspaceScope;
  environment: Environment | null;
  services: readonly string[];
  close: () => void;
}) {
  const toast = useToast();
  const [form, setForm] = useState(() => formOf(environment, environment ? [] : services));
  const [errors, setErrors] = useState<string[]>([]);
  const write = useSave(scope, environment, (name) => {
    toast.show(`${name} is saved.`);
    close();
  });
  function save() {
    const checked = settingsOfForm(form);
    if ('errors' in checked) return setErrors(checked.errors);
    setErrors([]);
    void write.submit({ ...checked.settings, requestId: crypto.randomUUID() });
  }
  return (
    <Dialog
      className="environment-dialog"
      title={environment ? `Change ${environment.name}` : 'New environment'}
      onClose={close}
      dismissible={!write.pending}
      description="Runs that already finished keep what they ran with."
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
      <div className="environment-form">
        <EnvironmentFields
          form={form}
          change={(patch) => {
            setForm((current) => ({ ...current, ...patch }));
            write.newIntent();
          }}
          services={services}
        />
      </div>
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
