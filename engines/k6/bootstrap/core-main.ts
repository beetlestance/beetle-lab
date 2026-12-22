import { K6_WRAPPER_OUTPUT_LIMIT_EXIT } from '@beetle/contracts/k6-diagnostics';
import { runStagedK6 } from '../wrapper/attempt/index.js';
import { runCore } from '../link/core.js';
import { imageOptions } from './profile.js';
import { createWriteStream } from 'node:fs';

/** The unprivileged half of the reporting engine: the wrapper, with files and frames over pipes. */
async function main(): Promise<void> {
  if (process.platform !== 'linux') throw new Error('profile');
  process.umask(0o077);
  const output = createWriteStream('', { fd: 3, autoClose: false });
  process.exitCode = await runCore({ input: process.stdin, output }, async (signals) => {
    const receipt = await runStagedK6(
      { ...imageOptions(signals.hard.signal), gracefulCancellation: signals.graceful.signal },
      { openMailbox: signals.openMailbox },
    );
    return receipt.ok ? 0 : receipt.reason === 'output_limit' ? K6_WRAPPER_OUTPUT_LIMIT_EXIT : 1;
  });
}
void main().catch(() => {
  process.exitCode = 1;
});
