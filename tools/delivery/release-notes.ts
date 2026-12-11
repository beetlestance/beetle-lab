/** Pure promotion inputs: the root package version and its hand-written CHANGELOG section. */
export interface PromotionVersion {
  /** Plain `X.Y.Z`. */
  readonly version: string;
  /** Release line `X.Y`. */
  readonly line: string;
  /** Git tag and GitHub release name `vX.Y.Z`. */
  readonly tag: string;
}
const numeric = '(0|[1-9][0-9]{0,8})';
const plain = new RegExp(`^${numeric}\\.${numeric}\\.${numeric}$`);
const prerelease = new RegExp(`^${numeric}\\.${numeric}\\.${numeric}-[0-9A-Za-z.-]{1,64}$`);
const maximumNotes = 60000;

/** Returns null for a prerelease version (skip promotion); refuses anything that is not semver. */
export function promotionVersion(value: unknown): PromotionVersion | null {
  if (typeof value !== 'string') throw Error('Package version required');
  const match = plain.exec(value);
  if (match) return { version: value, line: `${match[1]}.${match[2]}`, tag: `v${value}` };
  if (prerelease.test(value)) return null;
  throw Error('Package version is not promotable semver');
}

/**
 * Extracts the body below `## X.Y.Z` (optionally followed by whitespace and text such as
 * `— 2026-12-11`) up to the next `## ` heading. Missing, duplicate or empty sections refuse.
 */
export function changelogSection(markdown: string, version: string): string {
  if (!plain.test(version)) throw Error('Plain release version required');
  const lines = markdown.split(/\r?\n/);
  const heading = new RegExp(`^## ${version.replaceAll('.', '\\.')}(?:\\s|$)`);
  const starts = lines.flatMap((line, index) => (heading.test(line) ? [index] : []));
  if (starts.length === 0) throw Error(`CHANGELOG section ${version} missing`);
  if (starts.length > 1) throw Error(`CHANGELOG section ${version} duplicated`);
  const body: string[] = [];
  for (const line of lines.slice(starts[0]! + 1)) {
    if (line.startsWith('## ')) break;
    body.push(line);
  }
  const notes = body.join('\n').trim();
  if (!notes) throw Error(`CHANGELOG section ${version} empty`);
  if (notes.length > maximumNotes) throw Error(`CHANGELOG section ${version} too large`);
  return notes + '\n';
}
