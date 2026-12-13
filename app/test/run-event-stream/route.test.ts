import { afterEach, expect, it } from 'vitest';
import { encodeJson } from '@beetle/contracts';
import { apiSchemas, captureRunEventCursor, runEventStreamPath } from '@beetle/contracts/api';
import type { ApiError, Run } from '@beetle/contracts/api';
import type { FastifyInstance } from 'fastify';
import { createApiServer } from '../../src/adapters/inbound/http/api-errors.js';
import { configureSchemaCompilers } from '../../src/adapters/inbound/http/schema-compilers.js';
import { registerRunEventStreamRoute } from '../../src/adapters/inbound/http/run-event-stream/index.js';
import type { RunEventStreamOptions } from '../../src/adapters/inbound/http/run-event-stream/index.js';
import type { RunEventsQuery } from '../../src/ports/run-events.js';
import { fixture, request as ingest } from '../run-events/fixture.js';

class Busy extends Error {}
const servers = new Set<FastifyInstance>();
afterEach(async () => {
  await Promise.all([...servers].map((server) => server.close()));
  servers.clear();
});
const limits = { pollMs: 10, heartbeatMs: 50, lifetimeMs: 60_000, busyTicks: 3, maxStreams: 2 };

async function serve(overrides: { terminal?: boolean; busy?: () => boolean } = {}) {
  const f = fixture();
  const reads: RunEventsQuery[] = [];
  const classify = (error: unknown): ApiError['code'] | undefined => (error instanceof Busy ? 'storage_unavailable' : undefined);
  // Composition gives the server and the stream the same storage error bridge.
  const server = createApiServer({ classify });
  configureSchemaCompilers(server, { schemas: apiSchemas, encodeJson });
  const options: RunEventStreamOptions = {
    reader: {
      getRunEvents: async (query) => {
        reads.push(query);
        if (overrides.busy?.()) throw new Busy();
        return f.reader.get(query);
      },
    },
    runs: {
      getRun: async (key) => {
        const run = f.reads.get(key);
        return overrides.terminal ? ({ ...run, state: 'errored', outcome: 'inconclusive', reason: 'execution_lost' } as Run) : run;
      },
    },
    authorize: async () => undefined,
    classify,
    limits,
  };
  registerRunEventStreamRoute(server, options);
  servers.add(server);
  await server.listen({ host: '127.0.0.1', port: 0 });
  const address = server.server.address();
  if (!address || typeof address === 'string') throw new Error('Synthetic address missing');
  const path = runEventStreamPath({
    organizationId: f.query.scope.organizationId,
    workspaceId: f.query.scope.workspaceId,
    runId: f.query.id,
  });
  const url = `http://127.0.0.1:${address.port}${path}`;
  return { f, reads, server, url };
}
/** Reads SSE text until `done` holds for the frames so far, or the body ends. */
async function frames(response: Response, done: (frames: string[]) => boolean = () => false): Promise<string[]> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  for (;;) {
    const parts = text.split('\n\n').slice(0, -1);
    if (done(parts)) {
      await reader.cancel();
      return parts;
    }
    const chunk = await reader.read();
    if (chunk.done) return parts;
    text += chunk.value;
  }
}
const events = (all: string[]) => all.filter((frame) => frame.includes('event: run_event'));
const seqs = (all: string[]) => events(all).map((frame) => JSON.parse(/^data: (.+)$/m.exec(frame)![1]!).seq as number);
const lastId = (all: string[]) => /^id: (.+)$/m.exec(events(all).at(-1)!)![1]!;

it('streams durable events with cursor ids, follows new ones live and resumes from Last-Event-ID exactly', async () => {
  const { f, url } = await serve();
  f.events.ingest(ingest(f.binding, 0, 3));
  const controller = new AbortController();
  const response = await fetch(url, { signal: controller.signal });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
  expect(response.headers.get('cache-control')).toBe('no-store');
  const live = frames(response, (all) => events(all).length === 5);
  setTimeout(() => f.events.ingest(ingest(f.binding, 3, 2)), 30);
  const received = await live;
  controller.abort();
  expect(received[0]).toBe('retry: 2000');
  expect(seqs(received)).toEqual([1, 2, 3, 4, 5]);
  expect(events(received).map((frame) => captureRunEventCursor(/^id: (.+)$/m.exec(frame)![1]!).afterSeq)).toEqual([
    1, 2, 3, 4, 5,
  ]);
  const third = /^id: (.+)$/m.exec(events(received)[2]!)![1]!;
  const resumed = new AbortController();
  const first = /^id: (.+)$/m.exec(events(received)[0]!)![1]!;
  const again = await fetch(`${url}?cursor=${first}`, { headers: { 'Last-Event-ID': third }, signal: resumed.signal });
  expect(seqs(await frames(again, (all) => events(all).length === 2))).toEqual([4, 5]);
  resumed.abort();
});

it('refuses before any byte: malformed positions, unknown query fields, a busy first read and the stream cap', async () => {
  let busy = false;
  const { url } = await serve({ busy: () => busy });
  const malformed = await fetch(url, { headers: { 'Last-Event-ID': '!' } });
  expect(malformed.status).toBe(400);
  expect(await malformed.json()).toMatchObject({ code: 'malformed_request' });
  expect((await fetch(`${url}?limit=100`)).status).toBe(400);
  busy = true;
  const refused = await fetch(url);
  expect(refused.status).toBe(503);
  expect(refused.headers.get('content-type')).toContain('application/json');
  expect(await refused.json()).toMatchObject({ code: 'storage_unavailable', retryable: true });
  busy = false;
  const held = [new AbortController(), new AbortController()];
  const open = await Promise.all(held.map((controller) => fetch(url, { signal: controller.signal })));
  expect(open.map((response) => response.status)).toEqual([200, 200]);
  const capped = await fetch(url);
  expect(capped.status).toBe(429);
  expect(await capped.json()).toMatchObject({ code: 'rate_limited', retryable: true });
  held[0]!.abort();
  await expect.poll(async () => (await fetch(url, { signal: AbortSignal.timeout(200) }).catch(() => null))?.status).toBe(200);
  held[1]!.abort();
});

it('sends heartbeats, and an error frame once busy reads outlast the tolerance', async () => {
  let busy = false;
  const { url } = await serve({ busy: () => busy });
  const response = await fetch(url);
  const received = await frames(response, (all) => {
    if (all.includes(': heartbeat')) busy = true;
    return all.some((frame) => frame.startsWith('event: error'));
  });
  expect(received).toContain(': heartbeat');
  expect(received.at(-1)).toBe('event: error\ndata: {"code":"storage_unavailable","retryable":true}');
});

it('ends with an end frame once the Run is terminal and caught up, and answers 204 to a caught-up reconnect', async () => {
  const { f, url } = await serve({ terminal: true });
  f.events.ingest(ingest(f.binding, 0, 2));
  const received = await frames(await fetch(url));
  expect(seqs(received)).toEqual([1, 2]);
  const end = received.at(-1)!;
  expect(end.startsWith('event: end\n')).toBe(true);
  expect(JSON.parse(/^data: (.+)$/m.exec(end)![1]!)).toMatchObject({ state: 'errored', durableThrough: 2 });
  const done = await fetch(url, { headers: { 'Last-Event-ID': lastId(received) } });
  expect(done.status).toBe(204);
});

it('ends open streams when the server closes', async () => {
  const { server, url } = await serve();
  const response = await fetch(url);
  const reading = frames(response);
  await server.close();
  servers.delete(server);
  expect((await reading)[0]).toBe('retry: 2000');
});
