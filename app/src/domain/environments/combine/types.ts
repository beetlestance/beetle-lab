import type { SecretSources } from '../secrets.js';
import type { Config, EnvironmentType, SuiteEnvironments, SuiteFile } from '../types.js';

export interface CombineSource {
  readonly environment: { readonly id: string; readonly name: string; readonly type: EnvironmentType };
  /** A saved configuration of a suite without environments. */
  readonly config: Config;
}
export interface CombineInput {
  /** The first is the base: its identifiers and order are kept. */
  readonly sources: readonly CombineSource[];
  /** Names a new variable must not take: what the organisation and workspace already set, and secret names. */
  readonly reserved: ReadonlySet<string>;
  /** For each input content, `sha256:bytes`, the uploaded names whose newest upload holds it. */
  readonly files: ReadonlyMap<string, readonly SuiteFile[]>;
  /** What an environment has for secrets; a proposal is proven against exactly these. */
  readonly secrets: (environmentId: string) => SecretSources;
}
export interface CombineProblem {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}
export interface Difference {
  readonly handled: 'variable' | 'only' | 'not_combinable';
  readonly field: string;
  /** The variable's name. */
  readonly name?: string;
  /** Why something is limited with `only`. */
  readonly reason?: 'not_in_every_copy' | 'differs' | 'may_write';
  readonly values?: { readonly environmentId: string; readonly value: string }[];
  readonly environments?: string[];
}
export interface NeededFile {
  readonly environmentId: string;
  readonly sha256: string;
  readonly bytes: number;
}
export interface Proposal {
  readonly config: Config;
  readonly environments: SuiteEnvironments;
}
export interface Combination {
  readonly proposal: Proposal | null;
  readonly differences: Difference[];
  readonly differencesTotal: number;
  readonly files: NeededFile[];
  readonly problems: CombineProblem[];
}
