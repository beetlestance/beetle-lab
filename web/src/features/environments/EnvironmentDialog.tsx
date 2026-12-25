import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type { Environment } from '@beetle/contracts/api';
import { useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { useToast } from '../../components/Toast.js';
import { useWrite } from '../suites/useWrite.js';
import { EnvironmentFields } from './EnvironmentFields.js';
import { formOf, formProblems, settingsOf } from './form.js';
import type { EnvironmentForm } from './form.js';
import { SaveDialog } from './SaveDialog.js';
import { isProtected } from './useEnvironments.js';

/** Workspace lists and previews read the same environments, and service accounts name the ones they may run. */
export const refreshEnvironments = (client: QueryClient, organizationId: string) =>
  Promise.all(
    [queryKeys.organization(organizationId), queryKeys.serviceAccounts].map((queryKey) =>
      client.invalidateQueries({ queryKey }),
    ),
  );

function useSave(organizationId: string, environment: Environment | null) {
  const api = useApi();
  const client = useQueryClient();
  const scope = { kind: 'organization' as const, organizationId };
  return useWrite<EnvironmentForm & { requestId: string }, Environment>(
    ({ requestId, ...form }, signal) => {
      const body = { ...settingsOf(form), scope, requestId };
      return environment
        ? api.updateEnvironment({
            params: { organizationId, environmentId: environment.id },
            body: { ...body, expectedVersion: environment.version },
            signal,
          })
        : api.createEnvironment({ params: { organizationId }, body: { ...body, type: form.type }, signal });
    },
    () => refreshEnvironments(client, organizationId),
  );
}
/** Create or change one environment of the organisation. */
export function EnvironmentDialog({
  organizationId,
  environment,
  close,
}: {
  organizationId: string;
  environment: Environment | null;
  close: () => void;
}) {
  const toast = useToast();
  const [form, setForm] = useState(() => formOf(environment));
  const [errors, setErrors] = useState<string[]>([]);
  const write = useSave(organizationId, environment);
  useEffect(() => {
    if (!write.value) return;
    toast.show(`${write.value.name} is saved.`);
    close();
  }, [write.value]);
  function save() {
    const found = formProblems(form);
    setErrors(found);
    if (!found.length) void write.submit({ ...form, requestId: crypto.randomUUID() });
  }
  return (
    <SaveDialog
      title={environment ? `Change ${environment.name}` : 'New environment'}
      description="Every workspace of the organisation uses it. Runs that already finished keep what they ran with."
      errors={errors}
      write={write}
      save={save}
      close={close}
    >
      <EnvironmentFields
        form={form}
        fixed={!!environment}
        wasProtected={!!environment && isProtected(environment)}
        change={(patch) => {
          setForm((current) => ({ ...current, ...patch }));
          write.newIntent();
        }}
      />
    </SaveDialog>
  );
}
