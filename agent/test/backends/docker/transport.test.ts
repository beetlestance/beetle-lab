import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import { PassThrough } from 'node:stream';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { TRANSPORT_LIMITS, UnixDockerTransport } from '../../../src/backends/docker/index.js';
import type { DockerRequest, RequestFactory } from '../../../src/backends/docker/index.js';
import { operation } from './fixtures.js';

type SyntheticResponse = PassThrough & { statusCode: number; complete: boolean };
class SyntheticRequest extends EventEmitter {
  destroyed = false;
  body = '';
  response: SyntheticResponse | undefined;
  constructor(readonly options: RequestOptions, readonly send: (request: SyntheticRequest) => void) { super(); }
  end(body: string): void { this.body = body; queueMicrotask(() => this.send(this)); }
  destroy(): void { if(this.destroyed)return;this.destroyed = true;queueMicrotask(()=>this.emit('close')); }
  respond(status = 200): SyntheticResponse {
    const response = Object.assign(new PassThrough(), { statusCode: status, complete: true });
    this.response = response; this.emit('response', response as unknown as IncomingMessage);
    return response;
  }
}
function harness(send: (request: SyntheticRequest) => void) {
  const requests: SyntheticRequest[] = [];
  const factory = ((options: RequestOptions) => {
    const request = new SyntheticRequest(options, send); requests.push(request);
    return request as unknown as ClientRequest;
  }) as RequestFactory;
  return { transport: new UnixDockerTransport('/tmp/task-owned-docker.sock', factory), requests };
}
function call(extra: Partial<DockerRequest> = {}): DockerRequest {
  return { ...operation(), method: 'GET', path: '/version', ...extra };
}

describe('bounded Unix HTTP transport', () => {
  it.each([{ deadline: 5, completedAt: 20 }, { deadline: 120_000, completedAt: 30_001 }])('rejects late success when timer callback is delayed ($deadline ms requested)', async timing => {
    let now = 0; const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const { transport, requests } = harness(request => {
        const response = request.respond(); now = timing.completedAt;
        response.emit('data', Buffer.from('{}')); response.emit('end');
      });
      expect(await transport.request(call({ deadline: timing.deadline }))).toEqual({ ok: false, reason: 'deadline', dispatched: true });
      expect(requests[0]?.destroyed).toBe(true); expect(requests[0]?.response?.destroyed).toBe(true);
    } finally { clock.mockRestore(); }
  });
  it('uses only explicit Unix socket and returns bounded parsed JSON', async () => {
    const { transport, requests } = harness(request => request.respond().end('{"ApiVersion":"1.47"}'));
    expect(await transport.request(call())).toEqual({ ok: true, status: 200, body: { ApiVersion: '1.47' } });
    expect(requests[0]?.options).toMatchObject({ socketPath: '/tmp/task-owned-docker.sock', method: 'GET',
      path: '/version', agent: false, maxHeaderSize: 16_384 });
    expect(requests[0]?.options).not.toHaveProperty('host');
    expect(requests[0]?.destroyed).toBe(true);
    expect(requests[0]?.response?.destroyed).toBe(true);
  });
  it('handles empty mutation response and serializes only bounded request JSON', async () => {
    const { transport, requests } = harness(request => request.respond(204).end());
    expect(await transport.request(call({ method: 'POST', path: '/v1.47/containers/fake/start', body: { trusted: true } })))
      .toEqual({ ok: true, status: 204, body: null });
    expect(requests[0]?.body).toBe('{"trusted":true}');
    expect(requests[0]?.options.headers).toMatchObject({ 'content-length': 16 });
    expect(await transport.request(call({ body: { huge: 'x'.repeat(TRANSPORT_LIMITS.requestBytes) } })))
      .toEqual({ ok: false, reason: 'request_limit', dispatched: false });
    expect(requests).toHaveLength(1);
  });
  it.each(['http://remote/socket', 'relative', '/tmp/../docker.sock', '/tmp/socket\n'])('rejects invalid socket %s', path => {
    expect(() => new UnixDockerTransport(path)).toThrow('invalid_socket');
  });
  it('rejects host URLs, invalid API paths and nonfinite deadlines without dispatch', async () => {
    const { transport, requests } = harness(request => request.respond().end('{}'));
    for (const path of ['http://remote/containers', '//remote/containers', '/v1.46/containers/json', '/v1.47/containers/name#fragment']) {
      expect(await transport.request(call({ path }))).toEqual({ ok: false, reason: 'invalid_input', dispatched: false });
    }
    expect(await transport.request(call({ deadline: Infinity }))).toMatchObject({ ok: false, reason: 'invalid_input' });
    expect(requests).toHaveLength(0);
  });
  it.each(['bytes', 'fragments', 'malformed', 'utf8', 'early-close', 'error'])('bounds/rejects response %s and destroys streams', async kind => {
    const { transport, requests } = harness(request => {
      const response = request.respond();
      const scripts: Record<string, () => void> = {
        bytes: () => response.end(Buffer.alloc(TRANSPORT_LIMITS.responseBytes + 1, 32)),
        fragments: () => { for (let index = 0; index <= TRANSPORT_LIMITS.fragments; index++) response.write(' '); response.end(); },
        malformed: () => response.end('secret-canary'), utf8: () => response.end(Buffer.from([255])),
        'early-close': () => { response.complete = false; response.emit('close'); },
        error: () => response.emit('error', new Error('/private/secret-canary')),
      };
      scripts[kind]!();
    });
    const result = await transport.request(call());
    expect(result).toEqual({ ok: false, reason: ['bytes', 'fragments'].includes(kind) ? 'response_limit'
      : ['malformed', 'utf8'].includes(kind) ? 'malformed' : 'unavailable', dispatched: true });
    expect(JSON.stringify(result)).not.toContain('secret-canary');
    expect(requests[0]?.destroyed).toBe(true);
    expect(requests[0]?.response?.destroyed).toBe(true);
  });
  it('uses an absolute deadline despite continuous fragments and ignores delayed response', async () => {
    vi.useFakeTimers();
    try {
      const { transport, requests } = harness(request => { request.respond().write(' '); });
      const pending = transport.request(call({ ...operation(25) }));
      await vi.advanceTimersByTimeAsync(10);
      requests[0]?.response?.write(' ');
      await vi.advanceTimersByTimeAsync(20);
      expect(await pending).toEqual({ ok: false, reason: 'deadline', dispatched: true });
      requests[0]?.respond().end('{}');
      expect(requests[0]?.response?.destroyed).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  it('handles abort before dispatch and while response is incomplete, removing listener', async () => {
    const controller = new AbortController();
    const { transport, requests } = harness(request => request.respond().write(' '));
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const pending = transport.request(call({ signal: controller.signal }));
    await Promise.resolve(); controller.abort();
    expect(await pending).toEqual({ ok: false, reason: 'aborted', dispatched: true });
    expect(requests[0]?.response?.destroyed).toBe(true);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(await transport.request(call({ signal: controller.signal })))
      .toEqual({ ok: false, reason: 'aborted', dispatched: false });
    expect(requests).toHaveLength(1);
  });
  it('caps active operations at 64 and releases slots on cancellation', async () => {
    const controller = new AbortController();
    const { transport, requests } = harness(() => undefined);
    const pending = Array.from({ length: 64 }, () => transport.request(call({ signal: controller.signal })));
    expect(await transport.request(call())).toEqual({ ok: false, reason: 'overflow', dispatched: false });
    controller.abort();
    expect((await Promise.all(pending)).every(result => !result.ok && result.reason === 'aborted')).toBe(true);
    expect(requests).toHaveLength(64);
    expect(requests.every(request => request.destroyed)).toBe(true);
    const second = new AbortController(); second.abort();
    expect(await transport.request(call({ signal: second.signal }))).toMatchObject({ reason: 'aborted' });
  });
  it('never exposes request factory errors or retries', async () => {
    let count = 0;
    const factory = (() => { count++; throw new Error('/private/secret-canary'); }) as RequestFactory;
    const transport = new UnixDockerTransport('/tmp/task-owned.sock', factory);
    expect(await transport.request(call())).toEqual({ ok: false, reason: 'unavailable', dispatched: false });
    expect(count).toBe(1);
  });
});

it('admits named read-only installation inspections through the bounded transport', async () => {
  const {transport, requests} = harness(request => request.respond().end('{}'));
  const paths = ['/v1.47/images/' + encodeURIComponent('ghcr.io/beetlestance/k6:local') + '/json',
    '/v1.47/images/' + encodeURIComponent('registry.example:5000/team/engine@sha256:' + 'a'.repeat(64)) + '/json',
    '/v1.47/images/sha256:' + 'b'.repeat(64) + '/json', '/v1.47/networks/beetle-targets'];
  for (const path of paths) expect(await transport.request(call({path}))).toMatchObject({ok: true, status: 200});
  expect(requests.map(r => r.options.path)).toEqual(paths);
  expect(requests.every(r => r.options.method === 'GET')).toBe(true);
});
it('rejects named read-only installation path escapes and all new mutation routes before dispatch', async () => {
  const {transport, requests} = harness(request => request.respond().end('{}'));
  const images = ['repo%2F..%2F..%2Fcontainers%2Fsecret', 'repo%2fimage', 'repo%252Fimage',
    'http%3A%2F%2Fevil', 'repo%3Fpull', 'repo%23fragment', 'repo%5Cimage', 'repo%2F%2Fimage', '%', 'x'.repeat(257)];
  const paths = [...images.map(ref => `/v1.47/images/${ref}/json`), '/v1.47/networks/name?force=1',
    '/v1.47/networks/name%2F..%2Fcontainers', '/v1.47/networks/%6Eame'];
  for (const path of paths) expect(await transport.request(call({path}))).toMatchObject({ok: false, reason: 'invalid_input', dispatched: false});
  for (const method of ['POST', 'DELETE'] as const) {
    for (const path of ['/v1.47/images/engine/json', '/v1.47/networks/beetle-targets']) {
      expect(await transport.request(call({method, path}))).toMatchObject({ok: false, reason: 'invalid_input', dispatched: false});
    }
  }
  expect(requests).toHaveLength(0);
});

it('allows only fixed mailbox volume API paths', async () => {
  const {transport, requests} = harness(request => request.respond(204).end());
  const name = `beetle-${'a'.repeat(64)}-live`;
  for (const input of [{method: 'GET', path: `/v1.47/volumes/${name}`},
    {method: 'POST', path: '/v1.47/volumes/create'},
    {method: 'DELETE', path: `/v1.47/volumes/${name}?force=false`}] as const) {
    expect((await transport.request(call(input))).ok).toBe(true);
  }
  for (const path of ['/v1.47/volumes', `/v1.47/volumes/${name}?force=true`,
    `/v1.47/volumes/${name}/../foreign`, '/v1.47/volumes/foreign?force=false']) {
    expect(await transport.request(call({method: 'DELETE', path}))).toMatchObject({ok: false, reason: 'invalid_input', dispatched: false});
  }
  expect(requests).toHaveLength(3);
});

it('allows only a beetle-labelled read-only volume listing (decision 039)', async () => {
  const {transport, requests} = harness(request => request.respond(200).end('{"Volumes":[]}'));
  const filters = (value: unknown) => `/v1.47/volumes?filters=${encodeURIComponent(JSON.stringify(value))}`;
  const allowed = filters({label: ['dev.beetle.installation=4a0b64e4-a730-4d05-9967-f81157ddd982', 'dev.beetle.purpose=live-mailbox']});
  expect((await transport.request(call({method: 'GET', path: allowed}))).ok).toBe(true);
  for (const path of [filters({label: ['com.example=1']}), filters({dangling: ['true']}),
    filters({label: ['dev.beetle.purpose=live-mailbox'], name: ['x']}), `${allowed}&x=1`, '/v1.47/volumes?']) {
    expect(await transport.request(call({method: 'GET', path}))).toMatchObject({ok: false, reason: 'invalid_input', dispatched: false});
  }
  expect(await transport.request(call({method: 'DELETE', path: allowed}))).toMatchObject({ok: false, reason: 'invalid_input'});
  expect(requests).toHaveLength(1);
});
