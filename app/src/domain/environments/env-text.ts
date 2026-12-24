/**
 * Values are written as `.env` text: `NAME=value` lines, with `#` starting a comment line. The value is everything
 * after the first `=`, without the space around it; quotes are ordinary characters.
 */
export const VALUE_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
export const VALUE_LIMIT = 64;
export const VALUE_CHARACTERS = 4096;

export interface EnvValue {
  readonly name: string;
  readonly value: string;
}
export interface LineIssue {
  readonly line: number;
  readonly message: string;
}
/** Braces would let a value become a `{{secret.…}}` or `{{data.…}}` template once it is filled in. */
function valueIssue(name: string, value: string): string | null {
  if (value.length > VALUE_CHARACTERS) return `${name} is longer than ${VALUE_CHARACTERS} characters`;
  if (/[{}]/.test(value)) return `${name} cannot contain { or }`;
  if ([...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))
    return `${name} has a control character`;
  return null;
}
function lineOf(line: string, seen: ReadonlySet<string>): EnvValue | string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  const at = trimmed.indexOf('=');
  const name = trimmed.slice(0, at).trim();
  if (at < 0 || !VALUE_NAME.test(name)) return 'Write NAME=value, with a name of A-Z, 0-9 and _';
  if (seen.has(name)) return `${name} is set twice`;
  const value = trimmed.slice(at + 1).trim();
  return valueIssue(name, value) ?? { name, value };
}
export function parseValues(text: string): { values: EnvValue[]; issues: LineIssue[] } {
  const values: EnvValue[] = [];
  const issues: LineIssue[] = [];
  const seen = new Set<string>();
  for (const [index, line] of text.split('\n').entries()) {
    const read = lineOf(line, seen);
    if (read === null) continue;
    if (typeof read === 'string') issues.push({ line: index + 1, message: read });
    else {
      seen.add(read.name);
      values.push(read);
    }
  }
  if (values.length > VALUE_LIMIT) issues.push({ line: 1, message: `At most ${VALUE_LIMIT} values` });
  return { values, issues };
}
