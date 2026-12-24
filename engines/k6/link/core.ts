import type { Readable, Writable } from 'node:stream';
import { encodeFrame, readFrames } from './frames.js';
import type { Frame } from './frames.js';
import { receiveInputs } from './inputs.js';
import { listOutput, sendFile } from './outputs.js';
import { streamMailbox } from './stream-mailbox.js';
import type { MailboxFile } from '../wrapper/live-mailbox/index.js';

export interface CoreSignals {
  readonly graceful: AbortController;
  readonly hard: AbortController;
  /** Where live frames go: a pipe to the reporter, with no file behind it. */
  readonly openMailbox: () => Promise<MailboxFile>;
}
const MAX_LIVE_BACKLOG = 4_194_304;
/** Writes one frame and waits for the pipe, so a slow reporter slows the sender instead of growing memory. */
function sender(out: Writable) {
  return async (type: string, payload: Uint8Array | string): Promise<void> => {
    if (out.write(encodeFrame(type, payload))) return;
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        out.off('error', failed);
        resolve();
      };
      const failed = (error: Error) => {
        out.off('drain', done);
        reject(error);
      };
      out.once('drain', done);
      out.once('error', failed);
    });
  };
}
async function commands(frames: AsyncIterator<Frame>, signals: CoreSignals): Promise<void> {
  for (;;) {
    const next = await frames.next();
    if (next.done) return;
    // The reporter asks once for a graceful stop and then for a hard one.
    if (next.value.type === 'T') signals.graceful.abort();
    else if (next.value.type === 'K') signals.hard.abort();
  }
}
/**
 * The engine's own side, running as the unprivileged user. It takes its inputs from the reporter,
 * runs the wrapper and, once the wrapper has quiesced, sends every output file in order. It never sees the token.
 */
export async function runCore(
  io: { input: Readable; output: Writable },
  run: (signals: CoreSignals) => Promise<number>,
): Promise<number> {
  const frames = readFrames(io.input)[Symbol.asyncIterator]();
  const send = sender(io.output);
  const signals: CoreSignals = {
    graceful: new AbortController(),
    hard: new AbortController(),
    openMailbox: () =>
      Promise.resolve(
        streamMailbox(
          (frame) => {
            if (io.output.writableLength < MAX_LIVE_BACKLOG) io.output.write(encodeFrame('L', frame));
          },
          () => io.output.write(encodeFrame('E')),
        ),
      ),
  };
  await receiveInputs(frames);
  const listening = commands(frames, signals).catch(() => signals.hard.abort());
  const code = await run(signals);
  const files = [];
  for (const path of await listOutput()) files.push(await sendFile(path, send));
  await send('X', JSON.stringify({ exitCode: code, files }));
  io.output.end();
  void listening;
  return code;
}
