import type { EndpointArchiveReader, EndpointRecording } from '../../ports/endpoint-chart.js';
import { ENDPOINT_DATA_FILE, ENDPOINT_JOB_FILE } from './protocol.js';
import { createSpoolJobs } from './spool-job.js';

/** Hands a finished run's metric archive to the chart worker. A recording is at most 2 MiB, so few are kept. */
export function createEndpointArchiveReader(spool: string): EndpointArchiveReader {
  const run = createSpoolJobs<EndpointRecording>({
    spool,
    prefix: 'endpoints',
    jobFile: ENDPOINT_JOB_FILE,
    dataFile: ENDPOINT_DATA_FILE,
    kept: 4,
  });
  return {
    read: async ({ sha256, load }) => {
      const outcome = await run({ key: sha256, job: {}, load });
      return outcome.state === 'ready' ? { state: 'ready', recording: outcome.value } : outcome;
    },
  };
}
