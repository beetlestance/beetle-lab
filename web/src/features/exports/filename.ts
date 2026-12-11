/**
 * Save name for an exported script, after the suite and revision: "steady-1.2k-r4.js".
 * Suite names are free text, so anything outside a portable file-name alphabet becomes
 * "-", leading dots and dashes go (no hidden or option-like names), and the stem is
 * capped so the full name stays well under common 255-byte limits.
 */
const maximumStem = 96;
export function scriptFileName(suiteName: string, ordinal: number | undefined, extension: 'js' | 'zip'): string {
  const stem =
    suiteName
      .normalize('NFKD')
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^[.-]+/, '')
      .slice(0, maximumStem)
      .replace(/[.-]+$/, '') || 'suite';
  const revision = ordinal !== undefined && Number.isSafeInteger(ordinal) && ordinal > 0 ? `-r${ordinal}` : '';
  return `${stem}${revision}.${extension}`;
}
