/**
 * A stand-in for the ECS API that runs each task as a local Docker container (plan EP3, "Testing without
 * paid services"). It speaks just enough of the ECS JSON protocol for the `ecs` provider: RunTask,
 * DescribeTasks, ListTasks and StopTask. Point the agent at it with `AWS_ENDPOINT_URL_ECS`. It never
 * contacts AWS and ignores credentials. Not a test suite: a tool the maintainer runs by hand.
 *
 *   node --import tsx tools/qualification/ecs/double.ts --port 4599 --image <engine image> --network <docker network>
 *
 * Extra admin routes (not ECS): POST /double/lose/<task id> kills a task the way a Spot interruption would.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseArgs, promisify } from 'node:util';

const run = promisify(execFile);
const { values } = parseArgs({
  options: {
    port: { type: 'string' },
    image: { type: 'string' },
    network: { type: 'string' },
    region: { type: 'string', default: 'us-east-1' },
    container: { type: 'string', default: 'engine' },
    prefix: { type: 'string', default: 'ecsdouble' },
    entrypoint: { type: 'string', default: 'node' },
  },
});
const port = Number(values.port);
const { image, network, region, container, prefix, entrypoint } = values;
if (!Number.isInteger(port) || !image || !network) throw new Error('--port, --image and --network are required');
const account = '123456789012';

interface Override {
  cpu?: string;
  memory?: string;
  containerOverrides?: {
    name: string;
    cpu?: number;
    memory?: number;
    environment?: { name: string; value: string }[];
    command?: string[];
  }[];
}
interface Input {
  cluster?: string;
  taskDefinition?: string;
  startedBy?: string;
  tags?: { key: string; value: string }[];
  overrides?: Override;
  tasks?: string[];
  desiredStatus?: string;
  task?: string;
  reason?: string;
  clientToken?: string;
}
const docker = async (...args: string[]) => (await run('docker', args)).stdout.trim();
const stopped = new Map<string, { code: string; reason: string }>();
const byToken = new Map<string, string>();

const label = (key: string, value: string): string[] => ['--label', `${prefix}.${key}=${value}`];
const engineOverride = (input: Input) => input.overrides?.containerOverrides?.find((value) => value.name === container);
function limitsOf(input: Input): { memory: number; cpu: number } {
  const engine = engineOverride(input);
  const task = input.overrides;
  return { memory: engine?.memory ?? Number(task?.memory ?? 512), cpu: Number(engine?.cpu ?? task?.cpu ?? 256) };
}
/** The `docker create` flags for one task: the reporter's two capabilities, a read-only root, scratch volumes. */
function createFlags(input: Input, arn: string): string[] {
  const engine = engineOverride(input);
  const { memory, cpu } = limitsOf(input);
  return [
    ...label('arn', arn),
    ...label('cluster', input.cluster ?? 'default'),
    ...label('family', input.taskDefinition ?? ''),
    ...label('startedBy', input.startedBy ?? ''),
    ...label('tags', JSON.stringify(input.tags ?? [])),
    ...['--network', network!, '--user', '0:0', '--read-only', '--cap-drop', 'ALL'],
    ...['--cap-add', 'SETUID', '--cap-add', 'SETGID', '--security-opt', 'no-new-privileges:true'],
    ...['--memory', `${memory}m`, '--memory-swap', `${memory}m`, '--cpus', String(cpu / 1024)],
    ...[
      '--entrypoint',
      entrypoint!,
      '--stop-timeout',
      '10',
      '--tmpfs',
      '/tmp:rw,noexec,nosuid,nodev,size=16777216,mode=1777',
    ],
    ...['-v', '/beetle/input', '-v', '/beetle/output', '-v', '/beetle/secrets'],
    ...(engine?.environment ?? []).flatMap((item) => ['-e', `${item.name}=${item.value}`]),
  ];
}
async function runTask(input: Input) {
  if (input.clientToken && byToken.has(input.clientToken)) return describe([byToken.get(input.clientToken)!], false);
  const id = randomBytes(16).toString('hex');
  const name = `${prefix}-${id}`;
  const arn = `arn:aws:ecs:${region}:${account}:task/${input.cluster ?? 'default'}/${id}`;
  const engine = engineOverride(input);
  await docker('create', '--name', name, ...createFlags(input, arn), image!, ...(engine?.command ?? []));
  await docker('start', name);
  if (input.clientToken) byToken.set(input.clientToken, arn);
  return describe([arn], false);
}
interface Inspected {
  Name: string;
  State: { Status: string; ExitCode: number; OOMKilled: boolean; StartedAt: string; FinishedAt: string };
  Config: { Labels: Record<string, string> };
  Created: string;
}
async function all(): Promise<Inspected[]> {
  const ids = (await docker('ps', '-aq', '--filter', `label=${prefix}.arn`)).split('\n').filter(Boolean);
  if (ids.length === 0) return [];
  return JSON.parse(await docker('inspect', ...ids)) as Inspected[];
}
const OUT_OF_MEMORY = 'OutOfMemoryError: Container killed due to memory usage';
function stoppedFields(value: Inspected, id: string) {
  const stop = stopped.get(id);
  return {
    stopCode: stop?.code ?? 'EssentialContainerExited',
    stoppedReason: stop?.reason ?? 'Essential container in task exited',
    stoppedAt: new Date(value.State.FinishedAt).getTime() / 1000,
  };
}
function containerOf(value: Inspected, down: boolean) {
  const state = value.State;
  const ended = { exitCode: state.ExitCode, ...(state.OOMKilled ? { reason: OUT_OF_MEMORY } : {}) };
  return { name: container, lastStatus: down ? 'STOPPED' : 'RUNNING', ...(down ? ended : {}) };
}
function task(value: Inspected, includeTags: boolean) {
  const labels = value.Config.Labels;
  const arn = labels[`${prefix}.arn`]!;
  const id = arn.split('/').pop()!;
  const down = value.State.Status === 'exited' || value.State.Status === 'dead';
  const pending = value.State.Status === 'created';
  return {
    taskArn: arn,
    clusterArn: `arn:aws:ecs:${region}:${account}:cluster/${labels[`${prefix}.cluster`]}`,
    taskDefinitionArn: `arn:aws:ecs:${region}:${account}:task-definition/${labels[`${prefix}.family`]}:1`,
    startedBy: labels[`${prefix}.startedBy`] || undefined,
    lastStatus: down ? 'STOPPED' : pending ? 'PENDING' : 'RUNNING',
    desiredStatus: down || stopped.has(id) ? 'STOPPED' : 'RUNNING',
    createdAt: new Date(value.Created).getTime() / 1000,
    ...(down ? stoppedFields(value, id) : {}),
    containers: [containerOf(value, down)],
    ...(includeTags ? { tags: JSON.parse(labels[`${prefix}.tags`] ?? '[]') as unknown[] } : {}),
  };
}
async function describe(arns: string[], includeTags: boolean) {
  const known = await all();
  const tasks = known
    .filter((value) => arns.includes(value.Config.Labels[`${prefix}.arn`]!))
    .map((value) => task(value, includeTags));
  const found = new Set(tasks.map((item) => item.taskArn));
  return { tasks, failures: arns.filter((arn) => !found.has(arn)).map((arn) => ({ arn, reason: 'MISSING' })) };
}
async function list(input: Input) {
  const known = await all();
  const taskArns = known
    .map((value) => task(value, false))
    .filter((item) => !input.startedBy || item.startedBy === input.startedBy)
    .filter((item) => !input.desiredStatus || item.desiredStatus === input.desiredStatus)
    .map((item) => item.taskArn);
  return { taskArns };
}
async function stop(input: Input) {
  const id = (input.task ?? '').split('/').pop()!;
  const name = `${prefix}-${id}`;
  stopped.set(id, { code: 'UserInitiated', reason: input.reason ?? 'Task stopped by user' });
  void docker('stop', '--time', '10', name).catch(() => undefined);
  return { task: (await describe([input.task!], false)).tasks[0] };
}
async function lose(id: string) {
  stopped.set(id, { code: 'TerminationNotice', reason: 'Host EC2 (instance i-0123456789abcdef0) terminated.' });
  await docker('kill', `${prefix}-${id}`);
}
const handlers: Record<string, (input: Input) => Promise<unknown>> = {
  RunTask: async (input) => runTask(input),
  DescribeTasks: async (input) => describe(input.tasks ?? [], true),
  ListTasks: list,
  StopTask: stop,
};
async function body(request: IncomingMessage): Promise<Input> {
  const chunks: Buffer[] = [];
  for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Input;
}
function send(response: ServerResponse, status: number, value: unknown): void {
  const text = JSON.stringify(value);
  response.writeHead(status, {
    'content-type': 'application/x-amz-json-1.1',
    'content-length': Buffer.byteLength(text),
  });
  response.end(text);
}
createServer((request, response) => {
  const lost = /^\/double\/lose\/([0-9a-f]{32})$/u.exec(request.url ?? '');
  if (request.method === 'POST' && lost) {
    lose(lost[1]!).then(
      () => send(response, 200, {}),
      (error: Error) => send(response, 500, { message: error.message }),
    );
    return;
  }
  const operation =
    String(request.headers['x-amz-target'] ?? '')
      .split('.')
      .pop() ?? '';
  const handler = handlers[operation];
  if (!handler) return send(response, 400, { __type: 'InvalidAction', message: operation });
  body(request)
    .then(handler)
    .then((value) => send(response, 200, value))
    .catch((error: Error) => send(response, 400, { __type: 'InvalidParameterException', message: error.message }));
}).listen(port, '0.0.0.0', () => console.log(`ECS double listening on ${port}`));
