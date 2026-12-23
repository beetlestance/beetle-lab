import type {
  CreateEnvironmentRequest,
  RunProblem,
  RunValue,
  SuiteEnvironments,
  SuiteRevision,
} from '@beetle/contracts/api';

export type { RunProblem, RunValue, SuiteEnvironments };
export type EnvironmentSettings = Omit<CreateEnvironmentRequest, 'scope' | 'requestId'>;
export type EnvironmentType = EnvironmentSettings['type'];
export type SecretReference = EnvironmentSettings['secrets'][number];
export type ValueLevel = RunValue['level'];
export type Pin = SuiteRevision['inputManifest'][number];
export type SuiteFile = NonNullable<SuiteEnvironments['files']>[number];
export type Config = Record<string, unknown>;

export const problem = (code: RunProblem['code'], path: string, message: string): RunProblem => ({
  code,
  path: path.slice(0, 256),
  message: message.slice(0, 300),
});

/** Prod, and stage with confirmation on: only a signed-in person runs or changes these. */
export const isProtected = (environment: { type: EnvironmentType; confirm: boolean }): boolean =>
  environment.type === 'prod' || (environment.type === 'stage' && environment.confirm);

/** Prod never runs on a personal agent; stage only where an administrator allowed it. */
export const keepsPersonalAgentsOut = (environment: { type: EnvironmentType; personalAgents: boolean }): boolean =>
  environment.type === 'prod' || (environment.type === 'stage' && !environment.personalAgents);
