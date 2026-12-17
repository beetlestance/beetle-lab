import { afterEach, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = new URL('./api.sh', import.meta.url).pathname;
const token = 'T'.repeat(43);
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

/** A synthetic API: records each request and answers from `routes`. */
async function api(routes: (request: IncomingMessage, body: string) => [number, string]) {
  const seen: { method: string; url: string; authorization: string | undefined; body: string }[] = [];
  const server: Server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    seen.push({ method: request.method!, url: request.url!, authorization: request.headers.authorization, body });
    const [status, reply] = routes(request, body);
    response.writeHead(status, { 'content-type': 'application/json' }).end(reply);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address() as { port: number };
  const root = await mkdtemp(join(tmpdir(), 'beetle-api-sh-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const tokenFile = join(root, 'token');
  await writeFile(tokenFile, `Authorization: Bearer ${token}\n`, { mode: 0o600 });
  const run = (args: string[], file = tokenFile) =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) =>
      execFile('sh', [script, ...args], { env: { PATH: process.env.PATH, BEETLE_ORIGIN: `http://127.0.0.1:${address.port}`, BEETLE_TOKEN_FILE: file, TMPDIR: root } },
        (error, stdout, stderr) => resolve({ code: error ? Number(error.code) : 0, stdout, stderr })),
    );
  return { seen, run, root, tokenFile };
}

it('sends the token from the header file only, and prints the reply body', async () => {
  const f = await api(() => [200, '{"items":[],"nextCursor":null}']);
  const result = await f.run(['get', '/api/v2/organizations?limit=100']);
  expect(result).toEqual({ code: 0, stdout: '{"items":[],"nextCursor":null}', stderr: '' });
  expect(f.seen).toEqual([{ method: 'GET', url: '/api/v2/organizations?limit=100', authorization: `Bearer ${token}`, body: '' }]);
  const body = join(f.root, 'run.json');
  await writeFile(body, '{"requestId":"r"}');
  expect((await f.run(['post', '/api/v2/organizations/o/workspaces/w/runs', body])).code).toBe(0);
  expect(f.seen[1]).toMatchObject({ method: 'POST', body: '{"requestId":"r"}' });
});

it('exits 22 with the error body on a refusal and refuses an unsafe token file or path', async () => {
  const f = await api(() => [403, '{"code":"forbidden"}']);
  const refused = await f.run(['get', '/api/v2/auth/session']);
  expect(refused.code).toBe(22);
  expect(refused.stderr).toContain('HTTP 403 {"code":"forbidden"}');
  expect(refused.stderr + refused.stdout).not.toContain(token);
  await chmod(f.tokenFile, 0o644);
  expect((await f.run(['get', '/api/v2/organizations'])).code).toBe(2);
  await chmod(f.tokenFile, 0o600);
  expect((await f.run(['get', 'https://elsewhere.example.test/'])).code).toBe(2);
  expect((await f.run(['get', '/api/v2/x y'])).code).toBe(2);
  const loose = join(f.root, 'loose');
  await writeFile(loose, `Bearer ${token}\n`, { mode: 0o600 });
  expect((await f.run(['get', '/api/v2/organizations'], loose)).code).toBe(2);
  expect(f.seen).toHaveLength(1);
});

it('waits for a run to end and downloads only bytes that match their SHA-256', async () => {
  let reads = 0;
  const script = 'export default function () {}\n';
  const f = await api((request) => {
    if (request.url!.endsWith('/content')) return [200, script];
    return [200, JSON.stringify({ state: ++reads < 2 ? 'running' : 'finished', outcome: 'passed' })];
  });
  const ended = await f.run(['wait-run', '/api/v2/organizations/o/workspaces/w/runs/r', '30']);
  expect(ended.code).toBe(0);
  expect(JSON.parse(ended.stdout)).toEqual({ state: 'finished', outcome: 'passed' });
  const out = join(f.root, 'script.js');
  const sha = createHash('sha256').update(script).digest('hex');
  expect((await f.run(['download', '/api/v2/organizations/o/workspaces/w/exports/e/content', out, '0'.repeat(64)])).code).toBe(1);
  expect((await f.run(['download', '/api/v2/organizations/o/workspaces/w/exports/e/content', out, sha])).code).toBe(0);
  expect(await readFile(out, 'utf8')).toBe(script);
  expect((await f.run(['download', '/api/v2/organizations/o/workspaces/w/exports/e/content', out, sha])).code).toBe(2);
});
