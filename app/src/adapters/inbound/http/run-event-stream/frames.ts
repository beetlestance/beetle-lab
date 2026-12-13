import { encodeJson } from '@beetle/contracts';
import { encodeRunEventCursor } from '@beetle/contracts/api';
import type { RunEventPage, RunEventStreamEnd, RunEventStreamError } from '@beetle/contracts/api';

/** Compact JSON has no line breaks, so each payload is one `data:` line. */
export const heartbeatFrame = ': heartbeat\n\n';
export const reconnectFrame = ': reconnect\n\n';
export const retryFrame = (ms: number): string => `retry: ${ms}\n\n`;

/** One `run_event` frame per event; its id is the listRunEvents cursor positioned after it. */
export function eventFrames(page: RunEventPage): string[] {
  return page.items.map((event) => {
    const id = encodeRunEventCursor({
      organizationId: page.scope.organizationId,
      workspaceId: page.scope.workspaceId,
      runId: page.id,
      attemptId: page.activeAttemptId,
      generation: 1,
      afterSeq: event.seq,
    });
    return `id: ${id}\nevent: run_event\ndata: ${encodeJson(event, 65536)}\n\n`;
  });
}
export function endFrame(value: RunEventStreamEnd): string {
  return `event: end\ndata: ${encodeJson(value, 4096)}\n\n`;
}
export function errorFrame(value: RunEventStreamError): string {
  return `event: error\ndata: ${encodeJson(value, 1024)}\n\n`;
}
