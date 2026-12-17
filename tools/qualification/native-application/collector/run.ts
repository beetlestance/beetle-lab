/**
 * Release qualification of OTLP export against a real collector: two installations of the
 * candidate on one host, one exporting to a pinned collector, compared run by run.
 */
import assert, { AssertionError } from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { cleanup } from '../compose/evidence.js';
import { cleanupLiveVolumes } from '../live-volumes.js';
import { productTrial } from '../overhead/product.js';
import { comparison, degradedVerdict, modes } from './aggregate.js';
import type { DegradedTrial } from './aggregate.js';
import { collectorImage, expectedEnvironmentName, removeCollectors, startCollector } from './collector.js';
import { deliveryFacts } from './delivery.js';
import type { startupSteps } from './evidence.js';
import type { Expected } from './otlp.js';
import type { Prepared, Stack } from './stack.js';
import { agentCredential, Canaries, canaryRevision, openStack, prepare } from './stack.js';
import { awaitCoverage, degradedTrial, healthyDiagnostics, measure, readExportFile } from './trials.js';
const [bundle, output, context = 'default', extra] = process.argv.slice(2);
assert(bundle && output && isAbsolute(bundle) && isAbsolute(output) && !extra);
// Export-off must mean no OTEL_* reaches Compose: the stack would otherwise pass it through.
assert(!Object.keys(process.env).some((key) => key.startsWith('OTEL_')), 'OTEL_ variable in the harness environment');
const version = (JSON.parse(await readFile('package.json', 'utf8')) as { version: string }).version;
const expected: Expected = { version, environmentName: expectedEnvironmentName };
await mkdir(output, { mode: 0o700 });
const prepared: Prepared[] = [];
const results: Record<string, unknown> = { collectorImage };
let phase = 'startup';
let status = 'failed';
let stacks: { off: Stack; on: Stack } | undefined;
let collector: Awaited<ReturnType<typeof startCollector>> | undefined;

function mark(step: (typeof startupSteps)[number]) {
  results.startupStep = step;
}

async function start() {
  mark('prepare-off');
  const off = await prepare(bundle!, output!, 'off', context);
  prepared.push(off);
  mark('prepare-on');
  const on = await prepare(bundle!, output!, 'on', context);
  prepared.push(on);
  results.targetSourceSha256 = on.targetSourceSha256;
  mark('up-off');
  off.f.compose('up', '-d', '--no-build');
  // The collector joins the exporting stack's control network before its services start.
  mark('up-on-nostart');
  on.f.compose('up', '--no-start', '--no-build');
  mark('collector');
  collector = await startCollector({ context, project: on.f.project, directory: join(output!, 'collector') });
  mark('up-on');
  on.f.compose('up', '-d', '--no-build');
  const canaries = new Canaries();
  mark('open-off');
  const openedOff = await openStack(off, canaries);
  mark('open-on');
  stacks = { off: openedOff, on: await openStack(on, canaries) };
  mark('credential');
  canaries.add(agentCredential(on.f));
  mark('started');
  return canaries;
}

async function execute() {
  const canaries = await start();
  const { on } = stacks!;
  phase = 'trials';
  const done = await measure(stacks!, (trials) => {
    results.trials = trials;
  });
  results.limits = done.limits;
  results.comparison = comparison(done.trials);
  phase = 'coverage';
  const saved = await canaryRevision(on, canaries);
  await productTrial({ ...on.context, saved }, modes.length);
  results.coverage = await awaitCoverage(collector!.exportFile, expected);
  results.healthy = healthyDiagnostics(on);
  phase = 'degraded';
  const degraded: DegradedTrial[] = [];
  for (const [offset, name] of (['paused', 'stopped'] as const).entries()) {
    const index = modes.length + 1 + offset;
    degraded.push(await degradedTrial({ stack: on, collector: collector!.id, name, index, limits: done.limits }));
    results.degraded = degraded;
  }
  results.degradedVerdict = degradedVerdict(done.trials, degraded);
  phase = 'evidence';
  // Everything the collector received, including what the degraded cases sent once it answered.
  const content = await readExportFile(collector!.exportFile);
  results.delivery = deliveryFacts(content, expected, canaries.values());
  return verdict();
}

/** Every check passes, or the profile fails with each miss reported; nothing is retried. */
function verdict(): string {
  const compared = results.comparison as ReturnType<typeof comparison>;
  const delivery = results.delivery as ReturnType<typeof deliveryFacts>;
  const healthy = results.healthy as { failureLines: number; dropLines: number };
  const degraded = results.degradedVerdict as ReturnType<typeof degradedVerdict>;
  const quiet = healthy.failureLines === 0 && healthy.dropLines === 0;
  return compared.targetMet && delivery.problems.length === 0 && quiet && degraded.passed ? 'passed' : 'checks-failed';
}

async function teardown(): Promise<boolean> {
  let verified = true;
  for (const stack of prepared) {
    try {
      await removeCollectors(context, stack.f.project);
      const installation = stacks?.[stack.name].installationId;
      await cleanup(stack.f, installation);
      if (installation) cleanupLiveVolumes({ id: installation, user: '1000:1000', docker: stack.f.docker });
    } catch {
      verified = false;
    }
  }
  return verified;
}

try {
  status = await execute();
} catch (error) {
  results.failure = (error instanceof Error ? error.message : String(error)).slice(0, 512);
  // A closed flag: node:assert messages carry expressions and values, so only the class is kept.
  results.failureAssertion = error instanceof AssertionError;
  await writeFile(
    join(output, 'failure-private.txt'),
    String(error instanceof Error ? error.stack : error).slice(0, 16384),
    { flag: 'wx', mode: 0o600 },
  );
} finally {
  const cleanupVerified = await teardown();
  if (!cleanupVerified) status = 'failed';
  if (status !== 'passed') process.exitCode = 1;
  const base = prepared[0]?.f;
  await writeFile(
    join(output, 'outcome-private.json'),
    JSON.stringify(
      {
        status,
        phase,
        cleanupVerified,
        sourceRevision: base?.revision ?? null,
        architecture: base?.architecture ?? null,
        harnessNode: process.version,
        environment: base?.environment ?? null,
        imageIds: base?.imageIds ?? null,
        expectedVersion: version,
        results,
      },
      null,
      2,
    ),
    { flag: 'wx', mode: 0o600 },
  );
  console.log(JSON.stringify({ status, phase, cleanupVerified }));
}
