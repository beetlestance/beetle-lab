/** The input content one run may load: every dataset and request body counts, an input used twice counts twice. */
export const K6_INPUT_TOTAL_BYTES = 33_554_432;
/** What the engine reads into datasets: rows and columns of each one, cells of them all. */
export const K6_DATASET_LIMITS = Object.freeze({ rows: 10_000, columns: 64, cells: 250_000 });

const bytesOf = (reference: unknown): number => {
  const bytes = (reference as { input?: { bytes?: unknown } } | null | undefined)?.input?.bytes;
  return typeof bytes === 'number' && bytes > 0 ? bytes : 0;
};
const items = (value: unknown): readonly unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);

/** Input content a configuration loads. Tolerates drafts: what is not a reference yet counts as nothing. */
export function k6InputBytes(config: { readonly datasets?: unknown; readonly requests?: unknown }): number {
  const bodies = items(config.requests).map((request) => (request as { body?: unknown } | null)?.body);
  return [...items(config.datasets), ...bodies].reduce<number>((total, item) => total + bytesOf(item), 0);
}
