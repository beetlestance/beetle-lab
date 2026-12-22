import {
  ENGINE_LINK_LAUNCH_ENV,
  ENGINE_LINK_LOST_EXIT,
  ENGINE_LINK_REPORT_URL_ENV,
} from '@beetle/contracts/engine-link';
import { ENGINE_LINK_TOKEN_TTL_MS } from '@beetle/contracts/engine-link';
import { fileURLToPath } from 'node:url';
import { reportRun } from '../link/reporter.js';

/**
 * One container, one run. This process holds the run's token and speaks HTTP to the agent; the
 * wrapper and k6 run in `core-main.js` as another user and talk to it only through pipes.
 */
async function main(): Promise<void> {
  const url = process.env[ENGINE_LINK_REPORT_URL_ENV];
  const launch = process.env[ENGINE_LINK_LAUNCH_ENV];
  if (process.platform !== 'linux' || !url || !launch) {
    process.stderr.write('{"kind":"wrapper.error","reason":"profile"}\n');
    process.exitCode = 1;
    return;
  }
  process.umask(0o077);
  process.exitCode = await reportRun({
    url,
    launch,
    coreScript: fileURLToPath(new URL('./core-main.js', import.meta.url)),
    ttlMs: ENGINE_LINK_TOKEN_TTL_MS,
  });
}
// Ending the process is what ends the container and, with it, the core and k6: the reporter never waits for a
// child, a socket or a timer to let go, because a lost or refused engine must not outlive its run.
void main()
  .catch(() => {
    process.exitCode = ENGINE_LINK_LOST_EXIT;
  })
  .finally(() => process.exit());
