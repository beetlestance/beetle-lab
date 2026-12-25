import type { RunEndpointChart } from '@beetle/contracts/api';
import { validateApi } from '@beetle/contracts/api';
import { ENDPOINT_COPY, ENDPOINT_RECORDING_BYTES } from '@beetle/contracts/k6-live';
import type { EndpointArchiveReader } from '../../ports/endpoint-chart.js';
import type { RunArtifactsReader, RunAttemptReadKey } from '../../ports/run-artifacts.js';
import type { RunReader } from '../../ports/runs.js';
import { copiedChart } from './copy.js';
import type { Unpack } from './copy.js';

/** The recorded windows' file, the same one the other history reads use. */
const WINDOWS_KIND = 'metric-windows';
/** The largest archive read; the engine keeps less. */
const MAXIMUM_BYTES = 33_554_432;

export interface RunEndpointChartOptions {
  readonly runs: Pick<RunReader, 'getRun'>;
  readonly artifacts: RunArtifactsReader;
  readonly reader: EndpointArchiveReader | undefined;
  /** The whole stored file, verified against its published size and digest. */
  readonly read: (key: RunAttemptReadKey, artifactId: string) => Promise<Uint8Array>;
  readonly unpack: Unpack;
}

/**
 * Every endpoint over a recorded run (decision 091), rebuilt by the chart worker
 * from the metric archive while it is kept. Where that archive ends early, the engine kept a copy of this chart
 * instead (decision 097). Each way it can be missing is its own state.
 */
export async function runEndpointChart(
  options: RunEndpointChartOptions,
  key: RunAttemptReadKey,
): Promise<RunEndpointChart> {
  const run = await options.runs.getRun({ id: key.id, scope: key.scope });
  const reply = { id: key.id, scope: key.scope, attemptId: key.attemptId };
  const page = await options.artifacts.listRunArtifacts({
    ...key,
    limit: 2,
    kinds: [ENDPOINT_COPY.kind, WINDOWS_KIND],
  });
  const copy = page.items.find((item) => item.kind === ENDPOINT_COPY.kind);
  if (copy) {
    if (copy.bytes > ENDPOINT_RECORDING_BYTES) return { ...reply, state: 'limit' };
    return copiedChart(reply, await options.read(key, copy.artifactId), options.unpack);
  }
  const file = page.items[0];
  if (!file) {
    const ended = ['finished', 'cancelled', 'errored'].includes(run.state);
    return { ...reply, state: ended ? 'not_recorded' : 'pending' };
  }
  if (file.bytes > MAXIMUM_BYTES) return { ...reply, state: 'limit' };
  if (!options.reader) return { ...reply, state: 'unavailable' };
  const found = await options.reader.read({ sha256: file.sha256, load: () => options.read(key, file.artifactId) });
  if (found.state !== 'ready') return { ...reply, state: found.state };
  const { windows, samples, totals } = found.recording;
  const checked = validateApi('RunEndpointChart', { ...reply, state: 'ready', windows, samples, totals });
  if (!checked.ok) throw new Error('Invalid endpoint chart');
  return checked.value;
}
