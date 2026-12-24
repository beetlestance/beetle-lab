// Entry of the chart worker container: the backend image with this second entrypoint. It watches
// the spool and runs `chart-job.js` once per job; `--health` checks the heartbeat for Compose.
import { heartbeatFresh } from './heartbeat.js';
import { jobKinds, superviseSpool } from './supervisor.js';

process.umask(0o077);
const root = process.env.BEETLE_CHART_WORK_DIR;
if (!root) {
  process.stderr.write('BEETLE_CHART_WORK_DIR is required\n');
  process.exit(1);
}
if (process.argv[2] === '--health') process.exit(heartbeatFresh(root) ? 0 : 1);
const script = (name: string) => new URL(name, import.meta.url).pathname;
const supervisor = superviseSpool(
  root,
  jobKinds(script('./chart-job.js'), script('./profile-job.js'), script('./endpoint-job.js')),
);
const stop = () => void supervisor.close().then(() => process.exit(0));
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
