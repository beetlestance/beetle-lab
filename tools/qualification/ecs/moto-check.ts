/**
 * Drives the real `ecs` provider (agent/src/backends/ecs/) against a moto server, which implements RunTask,
 * DescribeTasks, ListTasks and StopTask at API level without containers. Free, and the only check of the provider
 * against an AWS-shaped API that the project runs: it has never been run on real AWS. Start moto first (see
 * README.md, or run moto-check.sh, which does everything), then:
 *
 *   AWS_ENDPOINT_URL_ECS=http://127.0.0.1:<port> AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test \
 *     node --import tsx tools/qualification/ecs/moto-check.ts
 *
 * Not a test suite: a tool the maintainer runs by hand. Everything it sends is synthetic. It refuses to run
 * unless AWS_ENDPOINT_URL_ECS names a loopback address, so it can never reach real AWS.
 */
import { CreateClusterCommand, ECSClient, ListTasksCommand, RegisterTaskDefinitionCommand } from '@aws-sdk/client-ecs';
import { ecsProvider, sdkApi } from '../../../agent/src/backends/ecs/index.js';
import { prepareRuntime, runtimeName } from '../../../agent/src/backends/docker/index.js';
import type { InstallationProfile } from '../../../agent/src/backends/docker/index.js';
import { parseEcsSettings } from '../../../agent/src/engine-provider/index.js';
import type { Operation } from '../../../agent/src/engine-provider/index.js';
import { runtimeIdOf } from '../../../agent/src/engine-provider/runtime-id.js';

const endpoint = process.env.AWS_ENDPOINT_URL_ECS ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):[0-9]+$/u.test(endpoint)) {
  throw new Error('AWS_ENDPOINT_URL_ECS must be a loopback moto address (for example http://127.0.0.1:5999)');
}
process.env.AWS_REGION = 'us-east-1';
const MiB = 1_048_576;
const digest = `sha256:${'0'.repeat(64)}`;
const budget = { cpuMillis: 500, memoryBytes: 512 * MiB, pids: 64, timeoutMs: 120_000, outputBytes: 16 * MiB };
const settings = parseEcsSettings({
  region: 'us-east-1',
  cluster: 'beetle-moto',
  family: 'beetle-engine',
  subnets: ['subnet-0123456789abcdef0'],
  securityGroups: ['sg-0123456789abcdef0'],
})!;
const manifest = {
  protocolVersion: '1.0',
  engineId: 'k6',
  engineVersion: '2.4.0',
  imageDigest: digest,
  protocolRange: { minimum: '1.0', maximum: '1.0' },
  schemas: {
    config: 'https://beetle-lab.dev/contracts/engines/k6/v1/suite',
    result: 'https://beetle-lab.dev/contracts/runner/v1/engine-result',
  },
  capabilities: ['http'],
  supportedControls: ['cpu', 'memory', 'pids', 'timeout', 'output'],
  defaultBudget: budget,
  minimumBudget: { ...budget, timeoutMs: 1, outputBytes: 1 },
  backends: ['docker'],
  network: { required: true, profile: 'target-egress' },
  phases: (['validate', 'prepare', 'execute', 'collect', 'seal'] as const).map((phase) => ({
    phase,
    timeoutMs: 120_000,
    workUnits: 100,
    outputBytes: 4 * MiB,
  })),
  entrypoint: { executable: 'node', arguments: ['/beetle/bootstrap/main.js'] },
};
const profile = (report: boolean): InstallationProfile => ({
  installationId: '11111111-1111-4111-8111-111111111111',
  imageDigest: digest,
  effectiveImage: { imageDigest: digest, environment: [], defaultRuntime: 'runc' },
  entrypoint: manifest.entrypoint,
  user: '1000:1000',
  stagingRoot: '/staging',
  network: { profile: 'target-egress', name: 'beetle-moto-targets' },
  tmpfsBytes: 16 * MiB,
  report,
  maximumBudget: { ...budget, memoryBytes: 256 * 1024 * MiB, cpuMillis: 64_000 },
});
function plan(attempt: string, options: { report: boolean; memoryBytes?: number }) {
  const offer = {
    protocolVersion: '1.0',
    organizationId: '22222222-2222-4222-8222-222222222222',
    workspaceId: '33333333-3333-4333-8333-333333333333',
    attemptId: attempt,
    intentDigest: 'a'.repeat(64),
    engine: { id: 'k6', imageDigest: digest, configVersion: 1 },
    installedIdentity: {
      manifestId: 'k6-v1',
      profileId: 'k6-local',
      catalogVersion: 1,
      manifestDigest: 'b'.repeat(64),
      profileDigest: 'c'.repeat(64),
      schemaDigest: 'd'.repeat(64),
    },
    inputs: [],
    budget: { ...budget, memoryBytes: options.memoryBytes ?? budget.memoryBytes },
    executionPolicy: { mode: 'parallel', preferIdle: false },
    requiredCapabilities: [],
    secretReferences: [],
    config: {},
  };
  const root = `/staging/${runtimeName({ installationId: profile(true).installationId, ...offer, generation: 1 })}`;
  const made = prepareRuntime({
    offer,
    manifest,
    profile: profile(options.report),
    generation: 1,
    ...(options.report
      ? { report: { url: 'http://agent:4313', launch: `beetle-${'e'.repeat(64)}:${'f'.repeat(64)}` } }
      : {}),
    staged: { input: `${root}/input`, output: `${root}/output`, secrets: `${root}/secrets` },
  });
  return made;
}
const results: string[] = [];
let failed = false;
function check(name: string, ok: boolean, detail: unknown): void {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${JSON.stringify(detail)}`);
  if (!ok) failed = true;
}
const operation = (): Operation => ({ deadline: performance.now() + 20_000 });
type Provider = ReturnType<typeof ecsProvider>;
type Planned = NonNullable<
  ReturnType<typeof plan> extends infer R ? (R extends { ok: true; value: infer V } ? V : never) : never
>;
const must = (attempt: string, report = true): Planned => {
  const made = plan(attempt, { report });
  if (!made.ok) throw new Error(`plan: ${made.reason}`);
  return made.value as Planned;
};
const count = async (client: ECSClient): Promise<number> =>
  (await client.send(new ListTasksCommand({ cluster: settings.cluster }))).taskArns?.length ?? 0;

async function connect(): Promise<{ client: ECSClient; provider: Provider }> {
  const client = new ECSClient({ region: 'us-east-1', endpoint, maxAttempts: 1 });
  await client.send(new CreateClusterCommand({ clusterName: settings.cluster }));
  await client.send(
    new RegisterTaskDefinitionCommand({
      family: settings.family,
      networkMode: 'bridge',
      containerDefinitions: [{ name: 'engine', image: 'beetle-lab-k6:moto', essential: true, cpu: 256, memory: 512 }],
    }),
  );
  // moto does not implement capacityProviderStrategy and fails RunTask when an awsvpc network configuration reaches
  // its ENI model (moto 5.1.22: no `private_dns_name`; the task definition here uses bridge mode), so the call it
  // receives has the launch type the strategy would have chosen and no network configuration. The local-Docker
  // double covers the strategy and network shapes.
  const real = sdkApi(settings);
  const api = {
    ...real,
    runTask: (input: Parameters<typeof real.runTask>[0], signal: AbortSignal) => {
      const rest = { ...input, launchType: 'FARGATE' as const };
      delete rest.capacityProviderStrategy;
      delete rest.networkConfiguration;
      return real.runTask(rest, signal).catch((error: unknown) => {
        results.push(`note  RunTask answered: ${error instanceof Error ? error.message : String(error)}`);
        throw error;
      });
    },
  };
  const limits = {
    maxRunSize: { cpuMillis: Infinity, memoryBytes: Infinity, pids: Infinity },
    maxConcurrentEngines: Infinity,
  };
  return { client, provider: ecsProvider(api, settings, limits) };
}

async function lifecycle(client: ECSClient, provider: Provider): Promise<void> {
  const good = must('44444444-4444-4444-8444-444444444444');
  const created = await provider.create(good, operation());
  check(
    'create checks the plan, makes no task',
    created.outcome === 'known' && created.value.state === 'created',
    created,
  );
  const started = await provider.start(good, operation());
  check('start is one RunTask', started.outcome === 'known' && started.value.state === 'running', started);
  const again = await provider.start(good, operation());
  check('a second start does not run a second task', again.outcome === 'known', again);
  const listed = await client.send(new ListTasksCommand({ cluster: settings.cluster, startedBy: good.name }));
  check('ListTasks by startedBy finds exactly one task', listed.taskArns?.length === 1, listed.taskArns);
  const seen = await provider.status(good, operation());
  check('status reads running', 'state' in seen && seen.state === 'running', seen);
  const stopped = await provider.stop(good, operation(), performance.now() + 5000);
  check('stop is StopTask', stopped.outcome === 'known', stopped);
  const after = await provider.status(good, operation());
  check('status after stop reads exited', 'state' in after && after.state === 'exited', after);
  const reaped = await provider.reap(good, operation(), { sealed: true, applicationAcknowledged: true });
  check('reap of a stopped task', reaped.outcome === 'known', reaped);
}

// Retirement: a task of the same attempt still running is found by its tags and stopped.
async function retirement(provider: Provider): Promise<void> {
  const second = must('55555555-5555-4555-8555-555555555555');
  await provider.create(second, operation());
  await provider.start(second, operation());
  const retired = await provider.reapRetired(second, operation(), {
    runtimeId: runtimeIdOf(second.name),
    daemonId: 'moto',
  });
  check('reapRetired stops the attempt by tag', retired.outcome === 'known', retired);
  const left = await provider.status(second, operation());
  check('the retired task is no longer running', 'state' in left && left.state !== 'running', left);
}

// Refusals: none of these may reach ECS.
async function refusals(client: ECSClient, provider: Provider): Promise<void> {
  const before = await count(client);
  const huge = plan('66666666-6666-4666-8666-666666666666', { report: true, memoryBytes: 200 * 1024 * MiB });
  const plain = plan('77777777-7777-4777-8777-777777777777', { report: false });
  for (const [name, refused] of [
    ['a size no Fargate task holds', huge],
    ['a plan that does not report', plain],
  ] as const) {
    if (!refused.ok) {
      check(`${name}: refused at prepare`, true, refused.reason);
      continue;
    }
    const result = await provider.start(refused.value, operation());
    check(`${name}: start is rejected`, result.outcome === 'rejected', result);
  }
  const afterRefusals = await count(client);
  check('no refused plan reached RunTask', afterRefusals === before, { before, afterRefusals });
}

async function run(): Promise<void> {
  const { client, provider } = await connect();
  await lifecycle(client, provider);
  await retirement(provider);
  await refusals(client, provider);
}
await run().catch((error: unknown) => {
  failed = true;
  results.push(`ERROR ${error instanceof Error ? error.message : String(error)}`);
});
console.log(results.join('\n'));
process.exit(failed ? 1 : 0);
