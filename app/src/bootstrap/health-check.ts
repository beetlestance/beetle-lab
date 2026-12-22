import { heartbeatFresh } from './chart-worker/heartbeat.js';
import { probeListener } from './health-probe.js';
import { listener } from './configuration.js';

// Bounds configuration acquisition as well as the complete HTTP probe.
const deadline = setTimeout(() => process.exit(1), 2000);
try {
  // The chart worker runs this image without the backend's configuration. A scheduler that cannot
  // replace the image's health check, as Compose does, runs this file there too.
  const { BEETLE_CHART_WORK_DIR: spool, BEETLE_CONFIG_FILE: configured } = process.env;
  const healthy =
    spool && !configured
      ? heartbeatFresh(spool)
      : await probeListener(listener(process.env), AbortSignal.timeout(2000));
  process.exitCode = healthy ? 0 : 1;
} catch {
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
}
