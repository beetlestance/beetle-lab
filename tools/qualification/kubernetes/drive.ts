/**
 * A small client for the Lab HTTP API, used by qualify.sh to start, cancel and watch runs. Run it with Node 24
 * (it needs no install): `node drive.ts <command>`. State (session, ids) is kept in $DRIVE_STATE.
 * Not a test suite: a tool the maintainer runs by hand. It only calls the installation's own /api/v2.
 *
 *   login | setup <targetUrl> | start <ok|long|oom|data> | state <runId> | wait <runId> [seconds] | cancel <runId> | export
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const origin = process.env.BEETLE_ORIGIN ?? 'http://127.0.0.1:4567';
const statePath = process.env.DRIVE_STATE ?? '/tmp/drive-state.json';
interface State {
  cookie?: string;
  csrf?: string;
  organizationId?: string;
  workspaceId?: string;
  revisions?: Record<string, string>;
}
const load = (): State => {
  try {
    return JSON.parse(readFileSync(statePath, 'utf8')) as State;
  } catch {
    return {};
  }
};
const state = load();
const save = () => writeFileSync(statePath, JSON.stringify(state), { mode: 0o600 });

/** What the API answers with, as far as this tool reads it. */
interface Entity {
  id: string;
  version?: number;
  state?: string;
  outcome?: string | null;
  reason?: string | null;
  csrfToken?: string;
  [key: string]: unknown;
}
const unwrap = (value: Entity, key: string): Entity => (value[key] as Entity | undefined) ?? value;

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  const raw = Buffer.isBuffer(body);
  const type = raw ? 'application/octet-stream' : 'application/json';
  const headers: Record<string, string> = { Origin: origin, 'X-Beetle-Local': '1', 'Content-Type': type };
  if (state.cookie) headers.Cookie = state.cookie;
  if (state.csrf) headers['X-Beetle-CSRF'] = state.csrf;
  const reply = await fetch(`${origin}/api/v2${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: raw ? new Uint8Array(body) : JSON.stringify(body) }),
  });
  const text = await reply.text();
  let json: unknown = text;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  const cookie = reply.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  if (cookie) state.cookie = cookie;
  return { status: reply.status, json };
}
async function must(method: string, path: string, body?: unknown): Promise<Entity> {
  const reply = await call(method, path, body);
  if (reply.status >= 300)
    throw new Error(`${method} ${path} -> ${reply.status} ${JSON.stringify(reply.json).slice(0, 600)}`);
  return reply.json as Entity;
}
const scope = () => ({ kind: 'workspace', organizationId: state.organizationId, workspaceId: state.workspaceId });
const base = () => `/organizations/${state.organizationId}/workspaces/${state.workspaceId}`;

/** One request against the target; the three suites differ only in their load plan. */
function config(target: string, plan: object, path: string, datasets: object[] = []) {
  return {
    version: 1,
    target,
    readiness: {
      path: '/',
      attempts: 10,
      intervalMs: 1000,
      timeoutMs: 2000,
      wallBudgetMs: 30000,
      expectedStatus: 200,
      assertions: [],
    },
    datasets,
    secrets: [],
    requests: [
      {
        id: 'ping',
        name: 'Ping',
        method: 'GET',
        path,
        query: {},
        headers: {},
        assertions: [{ id: 'ok', required: true, kind: 'statusEq', value: 200 }],
      },
    ],
    loadPlan: {
      version: 1,
      scenarios: [{ id: 'steady', name: 'steady', startTime: '0s', gracefulStop: '5s', ...plan }],
      slos: [],
    },
    selections: [
      { scenarioId: 'steady', entries: [{ requestId: 'ping', weight: 1, wait: { durationMs: 200, jitterMs: 0 } }] },
    ],
  };
}
const suites = (target: string, rows: object) => ({
  ok: config(target, { executor: 'constant-vus', vus: 2, duration: '20s' }, '/'),
  long: config(target, { executor: 'constant-vus', vus: 2, duration: '130s' }, '/'),
  // A suite that reads an uploaded file, so the engine fetches it (from the agent or the artefact store).
  data: config(target, { executor: 'constant-vus', vus: 2, duration: '20s' }, '/{{data.rows.id}}', [
    { id: 'rows', selection: 'random', kind: 'csv', input: rows },
  ]),
  // Many virtual users with a small memory budget: the engine's container is killed for memory.
  oom: config(target, { executor: 'constant-vus', vus: 400, duration: '120s' }, '/big'),
});
/** Uploads a CSV of about 5 MiB (data over 256 KiB leaves the k6 script) and waits for it to be published. */
async function upload(): Promise<{ id: string; sha256: string; bytes: number }> {
  const rows = Array.from({ length: 9000 }, (_, at) => `${at},${String(at).padEnd(580, 'x')}`);
  const bytes = Buffer.from(`id,text\n${rows.join('\n')}\n`);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const created = unwrap(
    await must('POST', `${base()}/inputs`, {
      scope: scope(),
      requestId: randomUUID(),
      name: 'rows.csv',
      sha256,
      bytes: bytes.length,
    }),
    'input',
  );
  for (let at = 0; at < bytes.length; at += 65_536)
    await must('PUT', `${base()}/inputs/${created.id}/chunks?offset=${at}`, bytes.subarray(at, at + 65_536));
  const staged = unwrap(await must('GET', `${base()}/inputs/${created.id}`), 'input');
  await must('POST', `${base()}/inputs/${created.id}/seal`, {
    scope: scope(),
    requestId: randomUUID(),
    expectedVersion: staged.version,
  });
  for (let attempt = 0; attempt < 30; attempt++) {
    if (unwrap(await must('GET', `${base()}/inputs/${created.id}`), 'input').state === 'published') break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return { id: created.id, sha256, bytes: bytes.length };
}
async function setup(target: string): Promise<void> {
  const org = await must('POST', '/organizations', {
    scope: { kind: 'installation' },
    requestId: randomUUID(),
    name: 'Qualification',
    slug: `qual-${randomUUID().slice(0, 8)}`,
  });
  const organizationId = unwrap(org, 'organization').id;
  state.organizationId = organizationId;
  const ws = await must('POST', `/organizations/${organizationId}/workspaces`, {
    scope: { kind: 'organization', organizationId },
    requestId: randomUUID(),
    name: 'Kubernetes',
  });
  state.workspaceId = unwrap(ws, 'workspace').id;
  state.revisions = {};
  for (const [name, config] of Object.entries(suites(target, await upload()))) {
    const suite = await must('POST', `${base()}/suites`, { scope: scope(), requestId: randomUUID(), name });
    const created = unwrap(suite, 'suite');
    const revision = await must('POST', `${base()}/suites/${created.id}/revisions`, {
      scope: scope(),
      requestId: randomUUID(),
      expectedVersion: created.version,
      engineId: 'k6',
      configVersion: 1,
      config,
    });
    state.revisions[name] = unwrap(revision, 'revision').id;
  }
}
const memory = { ok: 536_870_912, data: 536_870_912, long: 536_870_912, oom: 100_663_296 } as const;
async function start(name: keyof typeof memory): Promise<string> {
  const run = await must('POST', `${base()}/runs`, {
    scope: scope(),
    requestId: randomUUID(),
    revisionId: state.revisions![name],
    engineProfile: 'k6-local',
    budget: { cpuMillis: 500, memoryBytes: memory[name], pids: 128, timeoutMs: 300_000, outputBytes: 67_108_864 },
    executionPolicy: { mode: 'parallel', preferIdle: false },
  });
  return unwrap(run, 'run').id;
}
const TERMINAL = new Set(['finished', 'cancelled', 'errored']);
/** One script export of the `ok` suite, followed to its end: the offline export engine, not a run. */
async function exportScript() {
  const listed = (await must('GET', `${base()}/exports/profiles`)) as Entity & { profiles?: string[] };
  const submitted = await must('POST', `${base()}/revisions/${state.revisions!.ok}/exports`, {
    scope: scope(),
    requestId: randomUUID(),
    revisionId: state.revisions!.ok,
    engineProfile: listed.profiles?.[0] ?? 'k6-local',
    budget: { cpuMillis: 500, memoryBytes: memory.ok, pids: 128, timeoutMs: 120_000, outputBytes: 4_194_304 },
    executionPolicy: { mode: 'parallel', preferIdle: false },
    options: { scriptTimeoutMs: 120_000, maximumBuildBytes: 1_048_576 },
  });
  const id = unwrap(submitted, 'export').id;
  const until = Date.now() + 150_000;
  for (;;) {
    const job = unwrap(await must('GET', `${base()}/exports/${id}`), 'export');
    const done = ['ready', 'failed', 'cancelled', 'unknown'].includes(job.state ?? '');
    if (done || Date.now() > until) return { id, state: job.state ?? null, reason: job.reason ?? null };
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
async function summary(runId: string) {
  const run = await must('GET', `${base()}/runs/${runId}`);
  const value = unwrap(run, 'run');
  return { state: value.state ?? 'unknown', outcome: value.outcome ?? null, reason: value.reason ?? null };
}
async function wait(runId: string, seconds: number) {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const now = await summary(runId);
    if (TERMINAL.has(now.state) || Date.now() > until) return now;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
const [command, a, b] = process.argv.slice(2);
if (command === 'login') {
  const session = await must('POST', '/auth/local', {});
  if (session.csrfToken) state.csrf = session.csrfToken;
} else if (command === 'setup') await setup(a!);
else if (command === 'start') console.log(await start(a as keyof typeof memory));
else if (command === 'export') console.log(JSON.stringify(await exportScript()));
else if (command === 'state') console.log(JSON.stringify(await summary(a!)));
else if (command === 'wait') console.log(JSON.stringify(await wait(a!, Number(b ?? 120))));
else if (command === 'cancel')
  await must('POST', `${base()}/runs/${a}/cancel`, { scope: scope(), requestId: randomUUID() });
else
  throw new Error(
    'usage: login | setup <targetUrl> | start <ok|long|oom|data> | state <id> | wait <id> [s] | cancel <id>',
  );
save();
