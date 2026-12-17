/**
 * The release a bound-upgrade case installs first (pure). The workflow resolves it as GitHub's
 * latest published release, the same source `ci.yml`'s upgrade case uses, and passes its version.
 * Only a release that can create an installation bound to the store qualifies: S3 binding shipped
 * in 2.3.0 (its first `compose.stores.yml`), PostgreSQL metadata in 3.0.0. An older source fails
 * the case; it is never skipped. A source newer than the candidate cannot be upgraded from.
 */

/** The first release whose fresh setup binds each store. */
export const BOUND_SOURCE_MINIMUM = { s3: '2.3.0', postgres: '3.0.0' } as const;
export type BoundStoreKind = keyof typeof BOUND_SOURCE_MINIMUM;

const plainRelease = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/u;

function parts(value: string, what: string): [number, number, number] {
  const match = plainRelease.exec(value);
  if (!match) throw Error(`${what} must be a plain X.Y.Z release`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}
/** Negative when `a` is the older plain release, zero when equal. */
export function comparePlain(a: string, b: string): number {
  const x = parts(a, 'a release');
  const y = parts(b, 'a release');
  for (let index = 0; index < 3; index += 1) if (x[index] !== y[index]) return Math.sign(x[index]! - y[index]!);
  return 0;
}
/** The source release, checked against the store's first binding release and the candidate. */
export function boundSourceRelease(value: unknown, store: BoundStoreKind, candidate: string): string {
  if (typeof value !== 'string') throw Error('BEETLE_BOUND_SOURCE_RELEASE must name the source release');
  parts(value, 'BEETLE_BOUND_SOURCE_RELEASE');
  parts(candidate, 'The candidate version');
  const minimum = BOUND_SOURCE_MINIMUM[store];
  if (comparePlain(value, minimum) < 0)
    throw Error(`The source release ${value} cannot create an installation bound to ${store} (first: ${minimum})`);
  if (comparePlain(value, candidate) > 0)
    throw Error(`The source release ${value} is newer than the candidate ${candidate}`);
  return value;
}
