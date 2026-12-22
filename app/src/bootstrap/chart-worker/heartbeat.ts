import { statSync } from 'node:fs';
import { join } from 'node:path';
import { HEARTBEAT_FILE } from './protocol.js';

/** True while the chart worker on this spool keeps its heartbeat fresh. */
export function heartbeatFresh(root: string): boolean {
  try {
    return Date.now() - statSync(join(root, HEARTBEAT_FILE)).mtimeMs < 30_000;
  } catch {
    return false;
  }
}
