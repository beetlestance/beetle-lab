import type { FastifyInstance, FastifyRequest, onRequestAsyncHookHandler } from 'fastify';
import { validateApi, RUN_ARTIFACT_CONTENT_ROUTE } from '@beetle/contracts/api';
import type { RunArtifactParams } from '@beetle/contracts/api';
import { K6_NATIVE_LOG_KIND, nativeLogReadable } from '@beetle/contracts/k6-native-log';
import type { RunArtifactsReader } from '../../../../ports/run-artifacts.js';
import type { RunReader } from '../../../../ports/runs.js';
import type { OutputByteStore } from '../../../../ports/output-bytes.js';
import { registerApiOperation } from '../api-route.js';
import { ApiFault, TransferBusy, apiErrorResponse } from '../api-errors.js';
import { OUTPUT_PACED_BYTES } from '../../../../ports/output-bytes.js';
import { RequestLifetimes } from '../request-lifetimes/index.js';
import type { RequestContext } from '../request-lifetimes/index.js';
import { header, selectRange } from '../byte-content.js';
import { sendArtifact } from '../artifact-content/index.js';
import { listArtifacts } from '../../../../application/run-artifacts/index.js';
import { RECORDINGS } from '@beetle/contracts/recordings';
import { principalOf } from '../access/context.js';
import { enforce } from '../access/enforce.js';
interface Options {
  reader: RunArtifactsReader;
  bytes?: Pick<OutputByteStore, 'read'>;
  authorize: onRequestAsyncHookHandler;
  /** Age gate for raw k6 stderr (decision 046); without it that kind is never served. */
  nativeLog?: { runs: Pick<RunReader, 'getRun'>; days: number; now: () => number };
}
const scope = (p: { organizationId: string; workspaceId: string }) => ({
  kind: 'workspace' as const,
  organizationId: p.organizationId.toLowerCase(),
  workspaceId: p.workspaceId.toLowerCase(),
});
export function registerRunArtifactRoutes(server: FastifyInstance, options: Options): { close(): Promise<void> } {
  // Two, so one long transfer of a large file does not hold back the small reads a run page makes.
  const owners = new RequestLifetimes(2, 30_000, 3_000);
  const transfer = largeTransfers();
  server.register(async (metadata) => {
    metadata.addHook('onRequest', options.authorize);
    registerApiOperation(metadata, 'listRunArtifacts', ({ params, query }) =>
      listArtifacts({ id: params.runId, attemptId: params.attemptId, scope: scope(params), ...query }, options.reader),
    );
  });
  server.register(async (content) => {
    content.addHook('onRequest', options.authorize);
    owners.register(content);
    content.route({
      method: 'GET',
      url: RUN_ARTIFACT_CONTENT_ROUTE,
      exposeHeadRoute: false,
      handler: async (request, reply) => {
        const parsed = validateApi('RunArtifactParams', request.params);
        if (
          !parsed.ok ||
          Object.keys(request.query as object).length !== 0 ||
          request.raw.httpVersion !== '1.1' ||
          header(request, 'transfer-encoding') !== undefined ||
          ![undefined, '0'].includes(header(request, 'content-length'))
        ) {
          throw new ApiFault('malformed_request');
        }
        const params: RunArtifactParams = parsed.value;
        const owner = owners.forRequest(request);
        const bytes = options.bytes;
        if (!bytes) throw new ApiFault('storage_unavailable');
        const published = await owner.run(() =>
          options.reader.getRunArtifact({
            id: params.runId.toLowerCase(),
            attemptId: params.attemptId.toLowerCase(),
            artifactId: params.artifactId.toLowerCase(),
            scope: scope(params),
          }),
        );
        requireSnapshotAccess(request, published.kind);
        await owner.run(() => requireReadableLog(options, params, published.kind));
        const record = published.record;
        const ifRange = header(request, 'if-range');
        const rangeHeader = header(request, 'range');
        const range = selectRange(
          ifRange === undefined || ifRange === `"${record.artifact.sha256}"` ? rangeHeader : undefined,
          record.artifact.bytes,
        );
        if (range === false)
          return reply
            .header('Content-Range', `bytes */${record.artifact.bytes}`)
            .code(416)
            .send(apiErrorResponse('invalid_value').body);
        return transfer(owner, record.artifact.bytes, range, () =>
          sendArtifact({ reply, owner, record, kind: published.kind, range, bytes }),
        );
      },
    });
  });
  return Object.freeze({ close: () => owners.close() });
}
/** The longest any one download may take, however large the file. */
const LONGEST_TRANSFER_MS = 10 * 60_000;
/** The slowest line a large file is still sent whole over. */
const MINIMUM_BYTES_PER_SECOND = 128 * 1024;
/**
 * One large file at a time, with time to match its size. A client that stops reading is cut far
 * sooner: by the proxy after about 35 s, or by the store when nothing has moved for a while.
 */
function largeTransfers() {
  let busy = false;
  return async <T>(
    owner: RequestContext,
    bytes: number,
    range: { start: number; endExclusive: number } | undefined,
    send: () => Promise<T>,
  ): Promise<T> => {
    const length = range ? range.endExclusive - range.start : bytes;
    if (length <= OUTPUT_PACED_BYTES) return send();
    if (busy) throw new TransferBusy();
    busy = true;
    try {
      const needed = 30_000 + Math.ceil((length / MINIMUM_BYTES_PER_SECOND) * 1000);
      owner.extend(Math.min(needed, LONGEST_TRANSFER_MS));
      return await send();
    } finally {
      busy = false;
    }
  };
}
/**
 * Decision 084: a heap snapshot holds the service's data, so reading the run is not enough. It
 * needs what starting a run needs, of the person's role and of a token's permissions.
 */
function requireSnapshotAccess(request: FastifyRequest, kind: string): void {
  if (kind !== RECORDINGS.heapSnapshot.kind) return;
  const principal = principalOf(request);
  if (!principal) throw new ApiFault('forbidden');
  enforce(principal, { name: 'createRun', need: 'ws:run' }, request);
}
/** Expiry is decided at read time from the Run's own request time and pin, so restored history obeys it too. */
async function requireReadableLog(options: Options, params: RunArtifactParams, kind: string): Promise<void> {
  if (kind !== K6_NATIVE_LOG_KIND) return;
  const gate = options.nativeLog;
  if (!gate || gate.days === 0) throw new ApiFault('artifact_expired');
  const run = await gate.runs.getRun({ id: params.runId.toLowerCase(), scope: scope(params) });
  if (
    !nativeLogReadable({ requestedAt: run.requestedAt, pinned: run.pinned === true, days: gate.days, now: gate.now() })
  )
    throw new ApiFault('artifact_expired');
}
