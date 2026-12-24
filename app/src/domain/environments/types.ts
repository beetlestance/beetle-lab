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

/** Cut to a length, without leaving half of a character pair behind. */
export const clip = (text: string, length: number): string =>
  text.slice(0, length).replace(/\p{Surrogate}/gu, '\ufffd');
/** Half a character pair on its own: not text, and PostgreSQL cannot read it out of JSON. */
export const hasLoneSurrogate = (text: string): boolean => /\p{Surrogate}/u.test(text);

/** Every problem is made here, so that names and paths of any length fit the reply that carries them. */
export const problem = (code: RunProblem['code'], path: string, message: string): RunProblem => ({
  code,
  path: clip(path, 256),
  message: clip(message, 300),
});

/** Prod, and stage with confirmation on: a signed-in person or an allowed service account runs these; a person changes them. */
export const isProtected = (environment: { type: EnvironmentType; confirm: boolean }): boolean =>
  environment.type === 'prod' || (environment.type === 'stage' && environment.confirm);

/** Prod never runs on a personal agent; stage only where an administrator allowed it. */
export const keepsPersonalAgentsOut = (environment: { type: EnvironmentType; personalAgents: boolean }): boolean =>
  environment.type === 'prod' || (environment.type === 'stage' && !environment.personalAgents);
