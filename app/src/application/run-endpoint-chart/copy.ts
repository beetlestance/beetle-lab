import type { RunEndpointChart } from '@beetle/contracts/api';
import { validateApi } from '@beetle/contracts/api';
import { ENDPOINT_RECORDING_BYTES } from '@beetle/contracts/k6-live';

/** Unpacks a gzipped file, and rejects one of more than `maximumBytes` unpacked. */
export type Unpack = (content: Uint8Array, maximumBytes: number) => Promise<string>;
type Reply = Pick<RunEndpointChart, 'id' | 'scope' | 'attemptId'>;

/** The engine's own copy (decision 097): its digest is checked by the read, its size and shape here. */
export async function copiedChart(reply: Reply, content: Uint8Array, unpack: Unpack): Promise<RunEndpointChart> {
  let input: unknown;
  try {
    input = JSON.parse(await unpack(content, ENDPOINT_RECORDING_BYTES));
  } catch {
    return { ...reply, state: 'malformed' };
  }
  const { windows, samples, totals } = (input ?? {}) as Partial<Record<'windows' | 'samples' | 'totals', unknown>>;
  const checked = validateApi('RunEndpointChart', {
    ...reply,
    state: 'ready',
    windows,
    samples,
    totals,
    coversWholeRun: true,
  });
  return checked.ok ? checked.value : { ...reply, state: 'malformed' };
}
