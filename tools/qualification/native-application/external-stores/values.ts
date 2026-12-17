/** Pure verdict and public projection of the external store profiles; nothing private leaves here. */

/** Every case the profile must pass, in the order it runs them. */
export const externalS3Cases = [
  'fresh-install',
  'publication-outage',
  'start-store-down',
  'retention-delete',
  'upgrade-from-floor',
  'move-to-s3',
  'move-to-local',
  'bound-upgrade-rollback',
  'bound-upgrade',
] as const;
export type CaseName = (typeof externalS3Cases)[number];
export type Fact = number | boolean | string | null;
export interface CaseResult {
  readonly status: 'passed' | 'failed';
  readonly seconds: number;
  readonly facts: Readonly<Record<string, Fact>>;
}
export type CaseResults = Partial<Record<CaseName, CaseResult>>;

const factKey = /^[a-z][A-Za-z0-9]{0,31}$/u;
const factText = /^[a-z0-9_.:-]{1,64}$/u;
/**
 * Only short closed facts: finite safe integers or rounded numbers, booleans, null, and
 * lower-case tokens. Anything else (errors, paths, identifiers with upper case) is dropped.
 */
export function closedFacts(input: Readonly<Record<string, unknown>>): Record<string, Fact> {
  const facts: Record<string, Fact> = {};
  for (const [key, value] of Object.entries(input).slice(0, 16)) {
    if (!factKey.test(key)) continue;
    if (value === null || typeof value === 'boolean') facts[key] = value;
    else if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER)
      facts[key] = Math.round(value * 10) / 10;
    else if (typeof value === 'string' && factText.test(value)) facts[key] = value;
  }
  return facts;
}
/** One external store profile: its name, the server it qualifies against and its cases in order. */
export interface StoreProfile<Name extends string> {
  readonly profile: string;
  readonly server: string;
  readonly cases: readonly Name[];
}
export const externalS3: StoreProfile<CaseName> = {
  profile: 'external-s3',
  server: 'versitygw-v1.12.0-posix',
  cases: externalS3Cases,
};
/** Passed only when every case passed and cleanup was verified; a missing case fails. */
export function profileVerdict<Name extends string = CaseName>(
  results: Partial<Record<Name, CaseResult>>,
  cleanupVerified: boolean,
  cases: readonly Name[] = externalS3Cases as readonly string[] as readonly Name[],
): 'passed' | 'failed' {
  if (!cleanupVerified) return 'failed';
  return cases.every((name) => results[name]?.status === 'passed') ? 'passed' : 'failed';
}
/** The public record: every case in order, `not_run` for one the profile never reached. */
export function publicOutcome<Name extends string = CaseName>(
  input: {
    readonly results: Partial<Record<Name, CaseResult>>;
    readonly cleanupVerified: boolean;
    readonly phase: string;
    readonly sourceRevision: string;
    readonly architecture: string;
  },
  profile: StoreProfile<Name> = externalS3 as StoreProfile<string> as StoreProfile<Name>,
) {
  const cases = profile.cases.map((name) => {
    const result = input.results[name];
    return result
      ? { name, status: result.status, seconds: result.seconds, facts: closedFacts(result.facts) }
      : { name, status: 'not_run' as const, seconds: null, facts: {} };
  });
  return {
    profile: profile.profile,
    status: profileVerdict(input.results, input.cleanupVerified, profile.cases),
    phase: factText.test(input.phase) ? input.phase : 'unknown',
    server: profile.server,
    cleanupVerified: input.cleanupVerified,
    sourceRevision: /^[a-f0-9]{40}$/u.test(input.sourceRevision) ? input.sourceRevision : null,
    architecture: input.architecture === 'amd64' ? 'amd64' : null,
    cases,
  };
}
