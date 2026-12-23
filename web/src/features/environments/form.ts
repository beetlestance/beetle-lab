import type { Environment } from '@beetle/contracts/api';
import { agentProblem } from './AgentDefault.js';
import type { AgentChoice } from './AgentDefault.js';
import { envProblems } from './envText.js';
import type { Row } from './RowList.js';
import { secretRowProblems, secretRows, secretsOf } from './SecretRows.js';

export type EnvironmentForm = {
  name: string;
  type: Environment['type'];
  values: string;
  secrets: Row[];
  agent: AgentChoice;
  rate: string;
  seconds: string;
  confirm: boolean;
  personalAgents: boolean;
  adminsOnly: boolean;
};

const blank: EnvironmentForm = {
  name: '',
  type: 'stage',
  values: '',
  secrets: [],
  agent: null,
  rate: '',
  seconds: '',
  confirm: false,
  personalAgents: false,
  adminsOnly: false,
};
export function formOf(environment: Environment | null): EnvironmentForm {
  if (!environment) return blank;
  const { maxRequestsPerSecond, maxDurationMs } = environment.limits;
  const { name, type, values, agent, confirm, personalAgents, adminsOnly } = environment;
  return {
    name,
    type,
    values,
    secrets: secretRows(environment.secrets),
    agent,
    rate: maxRequestsPerSecond === null ? '' : String(maxRequestsPerSecond),
    seconds: maxDurationMs === null ? '' : String(maxDurationMs / 1000),
    confirm,
    personalAgents,
    adminsOnly,
  };
}

const count = (value: string, maximum: number) => /^[1-9][0-9]{0,9}$/.test(value) && Number(value) <= maximum;
function limitErrors(form: EnvironmentForm): string[] {
  const errors: string[] = [];
  if (form.rate && !count(form.rate, 1_000_000_000)) errors.push('Requests a second must be a whole number.');
  if (form.seconds && !count(form.seconds, 172_800))
    errors.push('Longest run must be a whole number of seconds, up to 172800.');
  return errors;
}
export const formProblems = (form: EnvironmentForm): string[] =>
  [
    ...(form.name.trim() ? [] : ['Enter a name.']),
    ...envProblems(form.values),
    ...secretRowProblems(form.secrets),
    ...agentProblem(form.agent),
    ...limitErrors(form),
  ].slice(0, 8);
export function settingsOf(form: EnvironmentForm) {
  return {
    name: form.name.trim(),
    agent: form.agent,
    values: form.values,
    secrets: secretsOf(form.secrets),
    limits: {
      maxRequestsPerSecond: form.rate ? Number(form.rate) : null,
      maxDurationMs: form.seconds ? Number(form.seconds) * 1000 : null,
    },
    // What the type settles is sent as the type has it.
    confirm: form.type === 'prod' || (form.type === 'stage' && form.confirm),
    personalAgents: form.type === 'local' || (form.type === 'stage' && form.personalAgents),
    adminsOnly: form.adminsOnly,
  };
}
