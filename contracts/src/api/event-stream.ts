import { freezeSchema } from '../freeze.js';
import { validateApi } from './validate.js';
import type { RunParams } from './generated/types.js';

/** Server-sent events view of listRunEvents (decision 047); outside the JSON-only catalogue. */
export const RUN_EVENT_STREAM_ROUTE =
  '/api/v2/organizations/:organizationId/workspaces/:workspaceId/runs/:runId/events/stream';

/** Fixed per-backend bounds; documented in docs/system/contracts/run-event-stream.md. */
export const RUN_EVENT_STREAM_LIMITS = Object.freeze({
  /** Open streams per backend; the next one is refused with 429 rate_limited before any byte. */
  maxStreams: 8,
  /** Wait between reads once a stream has caught up with durable events. */
  pollMs: 1000,
  /** Comment frame cadence; below the bundled proxy's 35 s read timeout. */
  heartbeatMs: 15_000,
  /** A stream then ends without an end frame so the client reconnects through the session guard. */
  lifetimeMs: 300_000,
  /** Consecutive retryable read refusals tolerated inside a stream before an error frame. */
  busyTicks: 20,
  /** The `retry:` reconnection delay advertised to EventSource clients. */
  retryMs: 2000,
  /** Events per read, as listRunEvents. */
  pageLimit: 100,
});

export function runEventStreamPath(params: RunParams): string {
  if (!validateApi('RunParams', params).ok) throw new Error('Invalid run selection');
  let path: string = RUN_EVENT_STREAM_ROUTE;
  for (const key of ['organizationId', 'workspaceId', 'runId'] as const)
    path = path.replace(`:${key}`, params[key].toLowerCase());
  return path;
}

const template = (route: string) => route.replace(/:([A-Za-z]+)/g, '{$1}');
/** Public HTTP documentation for streaming routes, beside the binary transfers. */
export const apiStreamOperations = freezeSchema([
  {
    name: 'streamRunEvents',
    method: 'GET',
    path: template(RUN_EVENT_STREAM_ROUTE),
    params: 'RunParams',
    query: 'RunEventStreamQuery',
    requestHeaders: { 'Last-Event-ID': 'optional listRunEvents cursor; wins over the cursor query' },
    successStatus: 200,
    mediaType: 'text/event-stream',
    frames: {
      run_event: 'data: one AgentEvent of the active attempt; id: the listRunEvents cursor after that event',
      end: 'data: RunEventStreamEnd; sent once the Run is terminal and caught up, then the stream closes',
      error: 'data: RunEventStreamError; sent before closing on a read failure after the first page',
      heartbeat: `comment line every ${RUN_EVENT_STREAM_LIMITS.heartbeatMs} ms`,
    },
    notes:
      'Session cookie only (GET, no CSRF). A refused first read is a normal JSON ApiError and nothing is streamed. 204 means the Run is terminal with nothing after the cursor: stop reconnecting. At most 8 open streams per backend (429 rate_limited). A stream ends after 5 minutes without an end frame; reconnect with Last-Event-ID. Close the EventSource on end.',
  },
] as const);
