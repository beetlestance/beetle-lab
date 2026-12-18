// Entry of the chart worker container: the backend image with this second entrypoint. It watches
// the spool and runs `chart-job.js` once per job; `--health` checks the heartbeat for Compose.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { HEARTBEAT_FILE } from './protocol.js';
import { superviseSpool } from './supervisor.js';

process.umask(0o077);
const root = process.env.BEETLE_CHART_WORK_DIR;
if (!root) {
  process.stderr.write('BEETLE_CHART_WORK_DIR is required\n');
  process.exit(1);
}
if (process.argv[2] === '--health') {
  try {
    process.exit(Date.now() - statSync(join(root, HEARTBEAT_FILE)).mtimeMs < 30_000 ? 0 : 1);
  } catch {
    process.exit(1);
  }
}
const supervisor = superviseSpool(root, new URL('./chart-job.js', import.meta.url).pathname);
const stop = () => void supervisor.close().then(() => process.exit(0));
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
