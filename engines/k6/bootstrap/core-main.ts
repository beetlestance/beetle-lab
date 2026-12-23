import { ENGINE_LINK_INPUT_EXIT } from '@beetle/contracts/engine-link';
import { K6_WRAPPER_OUTPUT_LIMIT_EXIT } from '@beetle/contracts/k6-diagnostics';
import { runStagedK6 } from '../wrapper/attempt/index.js';
import type { StagedK6Receipt } from '../wrapper/attempt/index.js';
import { runCore } from '../link/core.js';
import { imageOptions } from './profile.js';
import { createWriteStream } from 'node:fs';

/** The suite or its inputs could not be turned into a script: k6 never ran, so no result is missing. */
function neverBuilt(receipt: StagedK6Receipt): boolean {
  if (receipt.reason === 'input' || receipt.reason === 'compile') return true;
  return receipt.reason !== 'cancelled' && receipt.execution?.ok === false && receipt.execution.code === 'build';
}
function exitCode(receipt: StagedK6Receipt): number {
  if (receipt.ok) return 0;
  if (receipt.reason === 'output_limit') return K6_WRAPPER_OUTPUT_LIMIT_EXIT;
  return neverBuilt(receipt) ? ENGINE_LINK_INPUT_EXIT : 1;
}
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
    return exitCode(receipt);
  });
}
void main().catch(() => {
  process.exitCode = 1;
});
