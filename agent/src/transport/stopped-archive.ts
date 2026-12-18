import { constants } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { encodeJson } from '@beetle/contracts';
import { stoppedRangeQuery, STOPPED_RANGE_REPLY_BYTES } from '@beetle/contracts/stopped-archive';
import type { HeldStoppedHold, StoppedHoldFile } from '@beetle/contracts/stopped-archive';
import type { FastifyRequest } from 'fastify';
import type { Operation } from '../backends/docker/index.js';
import type { GenerationKey } from '../journal/index.js';
import { readStoppedHold } from './absence.js';
import type { Services } from './absence.js';
import { AgentHttpError } from './types.js';

const READ_BYTES = 65536;
function check(budget: Operation): void {
  if (budget.signal?.aborted || performance.now() >= budget.deadline)
    throw new AgentHttpError(503, 'execution_lost', 'transport');
}
/** The extent still has the identity the agent froze at the stop. */
function frozen(file: StoppedHoldFile, stat: BigIntStats, uid: number): boolean {
  return (
    stat.isFile() &&
    stat.nlink === 1n &&
    stat.uid === BigInt(uid) &&
    String(stat.dev) === file.device &&
    String(stat.ino) === file.inode &&
    String(stat.size) === file.size &&
    String(stat.mtimeNs) === file.modifiedNs &&
    String(stat.ctimeNs) === file.changedNs
  );
}
const unavailable = () => new AgentHttpError(409, 'source_unavailable');

async function readExtent(
  hold: HeldStoppedHold,
  file: StoppedHoldFile,
  offset: number,
  length: number,
  budget: Operation,
): Promise<Buffer> {
  const path = join(hold.root.directory, file.relativePath);
  const named = async () => {
    const stat = await lstat(path, { bigint: true });
    if (!frozen(file, stat, hold.root.uid)) throw unavailable();
  };
  try {
    await named();
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!frozen(file, await handle.stat({ bigint: true }), hold.root.uid)) throw unavailable();
      const buffer = Buffer.alloc(length);
      for (let done = 0; done < length;) {
        check(budget);
        const want = Math.min(READ_BYTES, length - done);
        const { bytesRead } = await handle.read({ buffer, offset: done, length: want, position: offset + done });
        if (bytesRead < 1) throw unavailable();
        done += bytesRead;
      }
      if (!frozen(file, await handle.stat({ bigint: true }), hold.root.uid)) throw unavailable();
      return buffer;
    } finally {
      await handle.close();
    }
  } finally {
    await named().catch(() => undefined);
  }
}

/** One bounded range of a held extent, as the worker's fetch asks for it; nothing outside the hold is readable. */
export async function readStoppedRange(
  services: Services,
  scope: GenerationKey,
  request: FastifyRequest,
  budget: Operation,
): Promise<string> {
  const raw = request.query as Record<string, string | undefined>;
  if (Object.keys(raw).sort().join(',') !== 'lane,length,offset') throw new AgentHttpError(400, 'invalid_protocol');
  const asked = stoppedRangeQuery({ lane: raw.lane, offset: Number(raw.offset), length: Number(raw.length) });
  if (!asked) throw new AgentHttpError(400, 'invalid_protocol');
  const hold = await readStoppedHold(services, scope, budget);
  if (hold.status !== 'held' || Date.now() >= hold.expiresAtMs) throw unavailable();
  const file = hold.files.find((entry) => entry.lane === asked.lane);
  if (!file || asked.offset + asked.length > file.bytes) throw new AgentHttpError(400, 'invalid_protocol');
  const bytes = await readExtent(hold, file, asked.offset, asked.length, budget);
  check(budget);
  return encodeJson({ ...asked, data: bytes.toString('base64') }, STOPPED_RANGE_REPLY_BYTES);
}
