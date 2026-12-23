import { nativeCustody, NativeCustodyError } from '../native-custody/index.js';
import { OutputFiles } from './files.js';
import { OutputLifetime } from './lifetime.js';
import { nodePorts, OutputFailure } from './ports.js';
import type { OpenOutput } from './files.js';
import type { OutputPorts } from './ports.js';
import { snapshotRange } from './range-budget.js';
import type { OutputRange, OutputRangeOptions, OutputRangeResult } from './range-types.js';

/**
 * A file that is gone from the readable source root, or has another size, is `damaged`: waiting cannot
 * bring it back. A root that is missing or another directory, and a failed read, stay as they were.
 */
async function declared(files: OutputFiles, artifact: OutputRangeOptions['artifact']): Promise<OpenOutput> {
  let opened: OpenOutput;
  try {
    opened = await files.openOutput(artifact.relativePath);
  } catch (error) {
    if (await files.gone(artifact.relativePath)) throw new OutputFailure('damaged');
    throw error;
  }
  if (opened.file.stat.size === BigInt(artifact.bytes)) return opened;
  await files.closeOutput(opened);
  throw new OutputFailure('damaged');
}

/** Private fault seam; range originals have an independent processwide bound. */
export function startRange(input: OutputRangeOptions, ports: OutputPorts = nodePorts): OutputRange {
  const lease = nativeCustody.reserve('range');
  if (!lease) {
    const closed = Promise.resolve();
    return { result: Promise.resolve({ ok: false, reason: 'busy' }), quiesced: closed, close: () => closed };
  }
  const owner = new OutputLifetime<Extract<OutputRangeResult, { ok: true }>>(ports, () => {
    lease.release();
  });
  lease.own(owner);
  let files: OutputFiles;
  owner.start(
    () => {
      const options = snapshotRange(input);
      try {
        lease.bind(options.root.directory);
      } catch (error) {
        throw new OutputFailure(
          error instanceof NativeCustodyError && error.reason === 'busy' ? 'busy' : 'invalid_options',
        );
      }
      return options;
    },
    async (options) => {
      const source = { ...options.root, root: options.root, declared: options.declared ?? [] };
      files = new OutputFiles(source, ports, owner);
      const opened = await declared(files, options.artifact);
      try {
        const value = Buffer.alloc(Math.min(options.length, options.artifact.bytes - options.offset));
        let position = 0;
        while (position < value.length)
          position += await files.read(opened, value, position, options.offset + position);
        await files.finalCheck();
        owner.check();
        return { ok: true, value: new Uint8Array(value.buffer, value.byteOffset, value.length) };
      } finally {
        await files.closeOutput(opened);
      }
    },
    () => files.namedCheck(),
  );
  return owner.public;
}
