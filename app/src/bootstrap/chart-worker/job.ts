// The child of the chart worker: verifies one stopped archive and writes its history. Run as
// `node --max-old-space-size=64 chart-job.js <dir>`; it has no network, database or credential.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readFile, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { encodeLiveMetricHistory, liveMetricSubsetText } from '@beetle/contracts/api';
import { ArchiveScanError, captureStoppedHold, scan } from '@beetle/contracts/stopped-archive';
import type { ArchiveHost, ArchiveLane, RangeSource } from '@beetle/contracts/stopped-archive';
import { EXIT_LIMIT, EXIT_MALFORMED, HISTORY_FILE, JOB_FILE, LANES } from './protocol.js';

const hex = (text: string) => createHash('sha256').update(text).digest('hex');
class Files implements RangeSource {
  private readonly handles = new Map<ArchiveLane, { handle: FileHandle; bytes: number }>();
  async open(directory: string, bytes: ReadonlyMap<ArchiveLane, number>): Promise<void> {
    for (const lane of LANES) {
      const expected = bytes.get(lane);
      if (expected === undefined) continue;
      const handle = await open(join(directory, lane), constants.O_RDONLY | constants.O_NOFOLLOW);
      this.handles.set(lane, { handle, bytes: expected });
      if ((await handle.stat()).size !== expected) throw new ArchiveScanError('integrity');
    }
  }
  async read(lane: ArchiveLane, buffer: Uint8Array, position: number): Promise<number> {
    const file = this.handles.get(lane);
    if (!file || position < 0 || position >= file.bytes) throw new ArchiveScanError('invalid_options');
    const length = Math.min(65536, buffer.length, file.bytes - position);
    const { bytesRead } = await file.handle.read({ buffer, offset: 0, length, position });
    if (bytesRead < 1) throw new ArchiveScanError('integrity');
    return bytesRead;
  }
  async close(): Promise<void> {
    await Promise.all([...this.handles.values()].map(({ handle }) => handle.close()));
  }
}

async function build(directory: string): Promise<void> {
  const hold = captureStoppedHold(JSON.parse(await readFile(join(directory, JOB_FILE), 'utf8')) as unknown);
  if (hold.status !== 'held') throw new ArchiveScanError('missing');
  const files = new Files();
  try {
    await files.open(directory, new Map(hold.files.map((file) => [file.lane, file.bytes])));
    const host: ArchiveHost = {
      source: files,
      hasher: () => {
        const hash = createHash('sha256');
        return { update: (bytes) => void hash.update(bytes), digest: () => hash.digest('hex') };
      },
      check: () => undefined,
    };
    const history = await scan(host, {
      prefix: hold.prefix,
      scope: hold.scope,
      producerEpoch: hold.producerEpoch,
      subset: hold.subset,
      subsetDigest: hex(liveMetricSubsetText(hold.subset)),
      endpoints: true,
    });
    await writeFile(join(directory, HISTORY_FILE), encodeLiveMetricHistory(history, hex, hold.scope), { mode: 0o600 });
  } finally {
    await files.close();
  }
}

const directory = process.argv[2];
if (!directory) process.exit(EXIT_MALFORMED);
try {
  await build(directory);
} catch (error) {
  const reason = error instanceof ArchiveScanError ? error.reason : 'error';
  const detail = error instanceof Error ? error.message.slice(0, 200) : '';
  process.stderr.write(`${JSON.stringify({ component: 'chart-job', event: 'failed', reason, detail })}\n`);
  process.exitCode = error instanceof ArchiveScanError && error.reason === 'output_limit' ? EXIT_LIMIT : EXIT_MALFORMED;
}
