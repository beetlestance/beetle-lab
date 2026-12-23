import type { OutputBinding } from '../../../../domain/output-owner/index.js';
import { artifactDownload } from '@beetle/contracts';
import { createHash } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import { OUTPUT_PACED_BYTES, OutputByteError } from '../../../../ports/output-bytes.js';
import type { OutputByteStore, OutputFileRecord } from '../../../../ports/output-bytes.js';
import type { RequestContext } from '../request-lifetimes/index.js';
import { writeContent } from '../byte-content.js';
import { ApiFault } from '../api-errors.js';
interface Range {
  start: number;
  endExclusive: number;
}
function begin(
  reply: FastifyReply,
  record: OutputFileRecord<OutputBinding>,
  range: Range | undefined,
  kind: string,
): void {
  const artifact = record.artifact;
  const download = artifactDownload({ artifactId: artifact.artifactId, kind });
  reply.hijack();
  reply.raw.writeHead(range ? 206 : 200, {
    'Content-Type': download.contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Accept-Ranges': 'bytes',
    ETag: `"${artifact.sha256}"`,
    'Content-Disposition': `attachment; filename="${download.filename}"`,
    ...(artifact.bytes ? { 'Transfer-Encoding': 'chunked' } : { 'Content-Length': '0' }),
    ...(range ? { 'Content-Range': `bytes ${range.start}-${range.endExclusive - 1}/${artifact.bytes}` } : {}),
  });
}
/** One native range job; keep socket EOF behind original result, settlement and streamed integrity. */
export async function sendArtifact<B extends OutputBinding>(input: {
  reply: FastifyReply;
  owner: RequestContext;
  record: OutputFileRecord<B>;
  range: Range | undefined;
  kind: string;
  bytes: Pick<OutputByteStore<B>, 'read'>;
}): Promise<FastifyReply> {
  const { reply, owner, record, range, bytes, kind } = input;
  const selected = range ?? { start: 0, endExclusive: record.artifact.bytes };
  const hash = createHash('sha256');
  let count = 0;
  let started = false;
  try {
    await owner.run(async () => {
      const paced = selected.endExclusive - selected.start > OUTPUT_PACED_BYTES;
      const job = bytes.read(
        {
          record,
          ...selected,
          ...(paced ? { paced } : {}),
          sink: {
            write: async (chunk) => {
              owner.check();
              if (
                !(chunk instanceof Uint8Array) ||
                chunk.byteLength < 1 ||
                chunk.byteLength > 65536 ||
                count + chunk.byteLength > selected.endExclusive - selected.start
              )
                throw new ApiFault('storage_unavailable');
              count += chunk.byteLength;
              if (!range) hash.update(chunk);
              if (!started) {
                begin(reply, record, range, kind);
                started = true;
              }
              await writeContent(reply, chunk, owner.signal);
            },
          },
        },
        // The store reads this as time without progress, and takes no more than five minutes of it.
        {
          signal: owner.signal,
          deadline: Math.min(owner.deadline, performance.now() + 30_000),
          freeSpaceReserveBytes: 0,
        },
      );
      const results = await Promise.allSettled([job.result, job.settled]);
      for (const result of results) if (result.status === 'rejected') throw result.reason;
    });
    owner.check();
    if (count !== selected.endExclusive - selected.start || (!range && hash.digest('hex') !== record.artifact.sha256)) {
      throw new ApiFault('storage_unavailable');
    }
    if (!started) begin(reply, record, range, kind);
    reply.raw.end();
    return reply;
  } catch (error) {
    if (started) {
      reply.raw.destroy();
      return reply;
    }
    if (error instanceof OutputByteError)
      throw new ApiFault(error.code === 'busy' ? 'capacity_unavailable' : 'storage_unavailable');
    throw error;
  }
}
