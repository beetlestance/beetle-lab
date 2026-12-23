import type { Environment, SuiteEnvironments, SuiteRevision } from '@beetle/contracts/api';

export type Config = SuiteRevision['config'];
export type Pin = SuiteRevision['inputManifest'][number];
export type SuiteEnvironment = SuiteEnvironments['environments'][number];
export type FileChoice = SuiteEnvironment['datasets'][number];
export type RunProblem = {
  code:
    | 'not_listed'
    | 'requests'
    | 'no_requests'
    | 'file_missing'
    | 'file_unknown'
    | 'address_missing'
    | 'variable_unknown'
    | 'secret_missing'
    | 'config_invalid'
    | 'rate_limit'
    | 'rate_unbounded'
    | 'duration_limit'
    | 'agent_label'
    | 'archived'
    | 'digest_required';
  path: string;
  message: string;
};
/** What an environment version says, without its identity. */
export type EnvironmentSettings = Pick<
  Environment,
  'name' | 'services' | 'variables' | 'secrets' | 'agentLabel' | 'limits' | 'confirm' | 'adminsOnly'
>;
/** Either flag protects an environment: who may run and change it is checked for both. */
export const isProtected = (settings: Pick<EnvironmentSettings, 'confirm' | 'adminsOnly'>): boolean =>
  settings.confirm || settings.adminsOnly;

export function problem(code: RunProblem['code'], path: string, message: string): RunProblem {
  return { code, path: path.slice(0, 256), message: message.slice(0, 300) };
}
