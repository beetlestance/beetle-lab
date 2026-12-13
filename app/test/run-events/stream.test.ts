import { afterEach, expect, it } from 'vitest';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { runEventStreamPath } from '@beetle/contracts/api';
import type { BrowserSession } from '@beetle/contracts/api';
import { openApplication } from '../../src/bootstrap/api.js';
import type { Application } from '../../src/bootstrap/api.js';
import { storageFixture, settingsFixture } from '../storage/fixture.js';
import { fixture, request as ingest, scope } from './fixture.js';
const storage = storageFixture();
const handles = new Set<Application>();
afterEach(async () => {
  await Promise.all([...handles].map((app) => app.close()));
  handles.clear();
});
async function listening(path: string) {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('Synthetic port missing');
  const origin = `http://127.0.0.1:${address.port}`;
  await new Promise<void>((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  const app = await openApplication({
    externalOrigin: origin,
    metadata: { path, workerUrl: storage.workerUrl(), installation: settingsFixture().chain.installation, runtime: null },
  });
  handles.add(app);
  await app.server.listen({ host: '127.0.0.1', port: address.port });
  const pair = await fetch(origin + '/api/v2/auth/pair', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-beetle-pair': '1' },
    body: JSON.stringify({ bootstrapToken: app.bootstrapToken }),
  });
  expect(pair.status).toBe(200);
  await pair.json() as BrowserSession;
  return { origin, cookie: pair.headers.get('set-cookie')!.split(';')[0]! };
}
async function events(response: Response, count: number): Promise<string[]> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  for (;;) {
    const found = text.split('\n\n').filter((frame) => frame.includes('event: run_event'));
    if (found.length >= count) {
      await reader.cancel();
      return found.slice(0, count);
    }
    const chunk = await reader.read();
    if (chunk.done) throw new Error('Stream ended early');
    text += chunk.value;
  }
}

it('streams real metadata events through the composed session guard and resumes from Last-Event-ID', async () => {
  const f = fixture();
  const path = storage.path();
  f.db.prepare('VACUUM INTO ?').run(path);
  const metadata = await storage.open(path, { runs: f.config });
  await metadata.events.ingest(ingest(f.binding, 0, 4));
  await storage.close(metadata);
  const { origin, cookie } = await listening(path);
  const url = origin + runEventStreamPath({ organizationId: scope.organizationId, workspaceId: scope.workspaceId, runId: f.key.runId });
  expect((await fetch(url)).status).toBe(401);
  expect((await fetch(url, { headers: { cookie, origin: 'http://127.0.0.1:1' } })).status).toBe(403);
  const first = await events(await fetch(url, { headers: { cookie } }), 2);
  expect(first.map((frame) => JSON.parse(/^data: (.+)$/m.exec(frame)![1]!).seq)).toEqual([1, 2]);
  const id = /^id: (.+)$/m.exec(first[1]!)![1]!;
  const rest = await events(await fetch(url, { headers: { cookie, 'last-event-id': id } }), 2);
  expect(rest.map((frame) => JSON.parse(/^data: (.+)$/m.exec(frame)![1]!).seq)).toEqual([3, 4]);
});
