/**
 * Entry point of the Postgres helper thread (bundled as `postgres-helper.js` beside the metadata
 * worker). It answers one request at a time on its port and wakes the blocked caller through
 * `Atomics.notify`. It runs under a 32 MiB heap limit (decision 044, condition 3); exceeding it
 * terminates the thread, which the caller sees as a stopped heartbeat and reports `unavailable`.
 * A process-wide heap flag silently replaces that limit, so the helper checks the limit V8 actually
 * applies before connecting and refuses with `heap_limit` when it is larger.
 */
import { getHeapStatistics } from 'node:v8';
import { workerData } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import { HEARTBEAT, HEARTBEAT_INTERVAL_MS, HELPER_HEAP_HEADROOM_MB, SIGNAL, STARTUP_SEQ } from './bridge-protocol.js';
import type { HelperReply, HelperRequest, PostgresConnectionSettings } from './bridge-protocol.js';
import { HelperFailureError, HelperSession, failureOf } from './helper-session.js';

const data = workerData as {
  port: MessagePort;
  signal: SharedArrayBuffer;
  settings: PostgresConnectionSettings;
  heapMb: number;
};
const flag = new Int32Array(data.signal);
const port = data.port;
const session = new HelperSession(data.settings);

const heartbeat = setInterval(() => Atomics.add(flag, HEARTBEAT, 1), HEARTBEAT_INTERVAL_MS);

function wake(reply: HelperReply): void {
  port.postMessage(reply);
  Atomics.store(flag, SIGNAL, 1);
  Atomics.notify(flag, SIGNAL);
}

async function answer(request: HelperRequest): Promise<void> {
  try {
    if (request.kind === 'close') {
      await session.close();
      wake({ seq: request.seq, ok: true, rows: [], rowCount: 0 });
      clearInterval(heartbeat);
      port.close();
      return;
    }
    const result =
      request.kind === 'exec'
        ? await session.exec(request.text, request.idle)
        : await session.query(request.text, request.values, request.idle);
    wake({ seq: request.seq, ok: true, ...result });
  } catch (error) {
    wake({ seq: request.seq, ok: false, failure: failureOf(error) });
  }
}

try {
  if (getHeapStatistics().heap_size_limit > (data.heapMb + HELPER_HEAP_HEADROOM_MB) * 1024 * 1024) {
    throw new HelperFailureError({ reason: 'heap_limit' });
  }
  await session.open();
  wake({ seq: STARTUP_SEQ, ok: true, rows: [], rowCount: 0 });
  port.on('message', (request: HelperRequest) => void answer(request));
} catch (error) {
  wake({ seq: STARTUP_SEQ, ok: false, failure: failureOf(error) });
  clearInterval(heartbeat);
  port.close();
}
