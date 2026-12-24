import { createHash } from 'node:crypto';
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import type { ExportStore, ExportArtifacts } from '../../../../ports/exports.js';
import { OutputByteError } from '../../../../ports/output-bytes.js';
import type { OutputByteStore } from '../../../../ports/output-bytes.js';
import type { OutputBinding } from '../../../../domain/output-owner/index.js';
import { getRevisionScript } from '../../../../application/exports/index.js';
import type { ReadExportScript } from '../../../../application/exports/index.js';
import { registerApiOperation } from '../api-route.js';
import { ApiFault } from '../api-errors.js';
import { RequestLifetimes } from '../request-lifetimes/index.js';
import type { RequestContext } from '../request-lifetimes/index.js';
interface Options {
  readonly store: Pick<ExportStore, 'latestReady'>;
  readonly outputs: Pick<ExportArtifacts, 'published'>;
  readonly bytes?: Pick<OutputByteStore<OutputBinding>, 'read'>;
  readonly authorize: onRequestAsyncHookHandler;
}
/** Awaits both the read result and its settlement, mapping native byte faults to API faults. */
async function settle(job: { result: Promise<unknown>; settled: Promise<unknown> }): Promise<void> {
  try {
    const results = await Promise.allSettled([job.result, job.settled]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } catch (error) {
    if (error instanceof OutputByteError)
      throw new ApiFault(error.code === 'busy' ? 'capacity_unavailable' : 'storage_unavailable');
    throw error;
  }
}
/** One bounded in-memory copy of the published file; the shared native owner verifies custody. */
function reader(options: Options, owner: RequestContext): ReadExportScript {
  return async (key, artifact) => {
    const bytes = options.bytes;
    if (!bytes) throw new ApiFault('storage_unavailable');
    const record = await options.outputs.published(key);
    if (record.artifact.bytes !== artifact.bytes || record.artifact.sha256 !== artifact.sha256)
      throw new ApiFault('conflict');
    const copy = new Uint8Array(artifact.bytes);
    let count = 0;
    const job = bytes.read(
      {
        record,
        start: 0,
        endExclusive: artifact.bytes,
        sink: {
          write: async (chunk) => {
            owner.check();
            if (!(chunk instanceof Uint8Array) || count + chunk.byteLength > artifact.bytes)
              throw new ApiFault('storage_unavailable');
            copy.set(chunk, count);
            count += chunk.byteLength;
          },
        },
      },
      { signal: owner.signal, deadline: owner.deadline, freeSpaceReserveBytes: 0 },
    );
    await settle(job);
    if (count !== artifact.bytes || createHash('sha256').update(copy).digest('hex') !== artifact.sha256)
      throw new ApiFault('storage_unavailable');
    return copy;
  };
}
/** Read-only revision script route; its own transfer owner drains before the native lease closes. */
export function registerRevisionScript(server: FastifyInstance, options: Options): { close(): Promise<void> } {
  const owners = new RequestLifetimes(1, 30000);
  server.register(async (routes) => {
    routes.addHook('onRequest', options.authorize);
    owners.register(routes);
    routes.addHook('onRequest', async (_request, reply) => {
      reply.header('Cache-Control', 'no-store');
    });
    registerApiOperation(
      routes,
      'getRevisionScript',
      ({ params, query, signal }) => {
        const owner = owners.forSignal(signal);
        const key = {
          scope: {
            kind: 'workspace' as const,
            organizationId: params.organizationId.toLowerCase(),
            workspaceId: params.workspaceId.toLowerCase(),
          },
          id: params.revisionId.toLowerCase(),
          ...query,
        };
        return owner.run(() => getRevisionScript(key, options.store, reader(options, owner)));
      },
      { signalFor: (request) => owners.forRequest(request).signal },
    );
  });
  return Object.freeze({ close: () => owners.close() });
}
