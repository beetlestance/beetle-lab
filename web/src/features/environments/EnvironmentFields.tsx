import type { Environment } from '@beetle/contracts/api';
import { Checkbox, Select, TextInput } from '../../components/Fields.js';
import { AgentDefault } from './AgentDefault.js';
import type { EnvironmentForm } from './form.js';
import { SecretRows } from './SecretRows.js';
import { ValuesField } from './ValuesField.js';

type Change = (patch: Partial<EnvironmentForm>) => void;
type Props = { form: EnvironmentForm; change: Change };
/** Decision 094: said where the protection is turned off. */
const ENDS_PROTECTION =
  'Service accounts allowed to run it lose that permission, and need it again if you turn this back on.';
const rules: Record<Environment['type'], string> = {
  local:
    'People’s own machines. Each person can set their own values, and may run it on their own agent. Access tokens can run it.',
  stage:
    'A shared test system. Access tokens can run it unless a run asks for the name. Personal agents only if you allow them.',
  prod: 'The live system. A run always asks for the name, never goes to a personal agent, and is started by a signed-in person or a service account an administrator allowed. Its addresses are refused everywhere else.',
};
function Identity({ form, change, fixed }: Props & { fixed: boolean }) {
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
      <Select
        label="Type"
        value={form.type}
        disabled={fixed}
        hint={`${rules[form.type]}${fixed ? ' The type cannot be changed.' : ''}`}
        onChange={(event) => change({ type: event.target.value as Environment['type'] })}
      >
        <option value="local">Local</option>
        <option value="stage">Stage</option>
        <option value="prod">Prod</option>
      </Select>
    </>
  );
}
function Limits({ form, change }: Props) {
  return (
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
  );
}
function Protection({ form, change, wasProtected }: Props & { wasProtected: boolean }) {
  return (
    <fieldset className="environment-rows">
      <legend>Who may run it</legend>
      {form.type === 'stage' && (
        <>
          <Checkbox
            label="Ask for the environment’s name before a run"
            hint={wasProtected && !form.confirm ? ENDS_PROTECTION : undefined}
            checked={form.confirm}
            onChange={(event) => change({ confirm: event.target.checked })}
          />
          <Checkbox
            label="Allow personal agents"
            checked={form.personalAgents}
            onChange={(event) => change({ personalAgents: event.target.checked })}
          />
        </>
      )}
      <Checkbox
        label="Only admins of the organisation may run it"
        checked={form.adminsOnly}
        onChange={(event) => change({ adminsOnly: event.target.checked })}
      />
    </fieldset>
  );
}
export function EnvironmentFields({
  form,
  change,
  fixed,
  wasProtected,
}: Props & { fixed: boolean; wasProtected: boolean }) {
  return (
    <>
      <Identity form={form} change={change} fixed={fixed} />
      <ValuesField
        label="Values (a suite writes ${NAME} to use one)"
        value={form.values}
        change={(values) => change({ values })}
      />
      <SecretRows rows={form.secrets} change={(secrets) => change({ secrets })} />
      <AgentDefault
        label="Default agent"
        none="No default"
        value={form.agent}
        change={(agent) => change({ agent })}
        named={form.type === 'local'}
      />
      <Limits form={form} change={change} />
      <Protection form={form} change={change} wasProtected={wasProtected} />
    </>
  );
}
