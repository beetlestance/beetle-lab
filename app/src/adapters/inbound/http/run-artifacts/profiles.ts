import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import type { OutputByteStore } from '../../../../ports/output-bytes.js';
import type { RunAttemptReadKey } from '../../../../ports/run-artifacts.js';
import { runProfiles } from '../../../../application/run-profiles/index.js';
import type { RunProfilesOptions } from '../../../../application/run-profiles/index.js';
import { runEndpointChart } from '../../../../application/run-endpoint-chart/index.js';
import type { EndpointArchiveReader } from '../../../../ports/endpoint-chart.js';
import type { RunAttemptParams } from '@beetle/contracts/api';
import { registerApiOperation } from '../api-route.js';
import { ApiFault } from '../api-errors.js';

interface Options extends Omit<RunProfilesOptions, 'read'> {
  bytes?: Pick<OutputByteStore, 'read'>;
  authorize: onRequestAsyncHookHandler;
  endpoints: EndpointArchiveReader | undefined;
}
const READ_MS = 20_000;
const decompress = promisify(gunzip);
const unpack = async (content: Uint8Array, maximumBytes: number) =>
  (await decompress(content, { maxOutputLength: maximumBytes })).toString('utf8');

/** One published file, whole: a profile, its small report, or a metric archive. */
function reader(options: Options): RunProfilesOptions['read'] {
  return async (key: RunAttemptReadKey, artifactId: string) => {
    const bytes = options.bytes;
    if (!bytes) throw new ApiFault('storage_unavailable');
    const { record } = await options.artifacts.getRunArtifact({ ...key, artifactId });
    const content = Buffer.alloc(record.artifact.bytes);
    let offset = 0;
    const job = bytes.read(
      {
        record,
        start: 0,
        endExclusive: content.length,
        sink: {
          write: (chunk) => {
            if (offset + chunk.byteLength > content.length) return Promise.reject(new ApiFault('storage_unavailable'));
            content.set(chunk, offset);
            offset += chunk.byteLength;
            return Promise.resolve();
          },
        },
      },
      { signal: AbortSignal.timeout(READ_MS), deadline: performance.now() + READ_MS, freeSpaceReserveBytes: 0 },
    );
    for (const settled of await Promise.allSettled([job.result, job.settled]))
      if (settled.status === 'rejected') throw new ApiFault('storage_unavailable');
    if (offset !== content.length) throw new ApiFault('storage_unavailable');
    return content;
  };
}

const attemptKey = (params: RunAttemptParams): RunAttemptReadKey => ({
  id: params.runId.toLowerCase(),
  attemptId: params.attemptId.toLowerCase(),
  scope: {
    kind: 'workspace',
    organizationId: params.organizationId.toLowerCase(),
    workspaceId: params.workspaceId.toLowerCase(),
  },
});

/** The reads that hand a published file to the chart worker. */
export function registerRunProfileRoute(server: FastifyInstance, options: Options): void {
  server.register(async (scoped) => {
    scoped.addHook('onRequest', options.authorize);
    const read = reader(options);
    registerApiOperation(scoped, 'getRunProfiles', ({ params }) =>
      runProfiles({ ...options, read }, attemptKey(params)),
    );
    registerApiOperation(scoped, 'getRunEndpointChart', ({ params }) =>
      runEndpointChart({ ...options, reader: options.endpoints, read, unpack }, attemptKey(params)),
    );
  });
}
