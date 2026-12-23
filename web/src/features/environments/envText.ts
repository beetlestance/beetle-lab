/** The `.env` text values are written in. The server is the authority; this only shows what is set where. */
export function parseEnv(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    const at = trimmed.indexOf('=');
    if (!trimmed.startsWith('#') && at > 0) values.set(trimmed.slice(0, at).trim(), trimmed.slice(at + 1).trim());
  }
  return values;
}
/** What to fix in `.env` text before it is sent. */
export function envProblems(text: string): string[] {
  return text.split('\n').flatMap((line, index) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return [];
    if (!/^[A-Z][A-Z0-9_]{0,63}\s*=/.test(trimmed))
      return [`Line ${index + 1}: write NAME=value, with a name of A-Z, 0-9 and _.`];
    return /[{}]/.test(trimmed) ? [`Line ${index + 1}: a value cannot contain { or }.`] : [];
  });
}
