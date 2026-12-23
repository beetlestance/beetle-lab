export const labelPattern = /^[a-z0-9][a-z0-9._-]{0,39}$/;
/** The typed list as labels, or null when one is not a valid label or there are too many. */
export function labelList(text: string): string[] | null {
  const labels = [...new Set(text.split(',').map((label) => label.trim()))].filter(Boolean);
  return labels.length <= 10 && labels.every((label) => labelPattern.test(label)) ? labels : null;
}
