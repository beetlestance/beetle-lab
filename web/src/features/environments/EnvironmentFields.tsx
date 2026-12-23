import { Checkbox, TextInput } from '../../components/Fields.js';
import type { EnvironmentForm, Row } from './form.js';
import { RowList } from './RowList.js';
import { machineAddress } from './useEnvironments.js';

type Change = (patch: Partial<EnvironmentForm>) => void;
const providers = [
  { value: 'env', label: 'Environment variable on the agent' },
  { value: 'mounted', label: 'Mounted file on the agent' },
];

function Addresses({ form, change, services }: { form: EnvironmentForm; change: Change; services: readonly string[] }) {
  const warn = (row: Row) =>
    !form.agentLabel.trim() &&
    machineAddress(row.address ?? '') && (
      <p className="environment-warning" role="status">
        This address only works on one machine. Add an agent label below so runs go to that machine.
      </p>
    );
  return (
    <RowList
      title="Addresses by service"
      note="A suite names the service it tests and uses that service’s address here."
      what="address"
      columns={[
        { key: 'service', label: 'Service', maxLength: 64, placeholder: 'catalog', suggestions: services },
        { key: 'address', label: 'Address', maxLength: 4096, placeholder: 'https://catalog.example.com' },
      ]}
      rows={form.services}
      blank={{ service: '', address: '' }}
      change={(next) => change({ services: next })}
      below={warn}
    />
  );
}
function Values({ form, change }: { form: EnvironmentForm; change: Change }) {
  return (
    <>
      <RowList
        title="Variables"
        note="Write {{env.name}} in a request path, query, header or JSON body to use one."
        what="variable"
        columns={[
          { key: 'name', label: 'Name', maxLength: 64 },
          { key: 'value', label: 'Value', maxLength: 1024 },
        ]}
        rows={form.variables}
        blank={{ name: '', value: '' }}
        change={(variables) => change({ variables })}
      />
      <RowList
        title="Secrets"
        note="Where the agent finds each secret a suite declares. No secret value is stored here."
        what="secret"
        columns={[
          { key: 'name', label: 'Secret name', maxLength: 64 },
          { key: 'provider', label: 'Comes from', maxLength: 128, options: providers },
          { key: 'locator', label: 'Binding reference', maxLength: 128 },
        ]}
        rows={form.secrets}
        blank={{ name: '', provider: 'env', locator: '' }}
        change={(secrets) => change({ secrets })}
      />
    </>
  );
}
function Rules({ form, change }: { form: EnvironmentForm; change: Change }) {
  return (
    <>
      <TextInput
        label="Agent label (optional)"
        hint="Every run here goes to an agent with this label, as well as any label the workspace or suite requires."
        value={form.agentLabel}
        maxLength={40}
        onChange={(event) => change({ agentLabel: event.target.value })}
      />
      <div className="environment-limits">
        <TextInput
          label="Most requests a second (optional)"
          inputMode="numeric"
          value={form.rate}
          maxLength={10}
          onChange={(event) => change({ rate: event.target.value.trim() })}
        />
        <TextInput
          label="Longest run, in seconds (optional)"
          inputMode="numeric"
          value={form.seconds}
          maxLength={6}
          onChange={(event) => change({ seconds: event.target.value.trim() })}
        />
      </div>
      <fieldset className="environment-rows">
        <legend>Protection</legend>
        <Checkbox
          label="Ask for the environment’s name before a run"
          checked={form.confirm}
          onChange={(event) => change({ confirm: event.target.checked })}
        />
        <Checkbox
          label="Only owners and admins may run it"
          checked={form.adminsOnly}
          onChange={(event) => change({ adminsOnly: event.target.checked })}
        />
        <p className="environment-note">
          With either one, this environment is protected: only a signed-in person can run or change it. Access tokens
          and service accounts cannot, and it does not run on a personal agent.
        </p>
      </fieldset>
    </>
  );
}
export function EnvironmentFields({
  form,
  change,
  services,
}: {
  form: EnvironmentForm;
  change: Change;
  services: readonly string[];
}) {
  return (
    <>
      <TextInput
        label="Name"
        value={form.name}
        maxLength={128}
        placeholder="stage"
        autoComplete="off"
        onChange={(event) => change({ name: event.target.value })}
      />
      <Addresses form={form} change={change} services={services} />
      <Values form={form} change={change} />
      <Rules form={form} change={change} />
    </>
  );
}
