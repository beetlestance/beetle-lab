/** The two installations this profile compares: one with export off, one exporting to the collector. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readReadyPublic } from '../compose/public.js';
import type { Fixture } from '../compose/fixture.js';
import { candidate } from '../load/candidate.js';
import { value } from '../public-api.js';
import { saveRevision } from '../public-api.js';
import { counts } from '../../resources/lifecycle/observations.js';
import { controlRoles } from '../overhead/aggregate.js';
import type { ProductContext } from '../overhead/product.js';
import { open, withTarget } from '../overhead/session.js';
import { writeTarget } from '../overhead/target.js';
import { configuration } from '../telemetry/config.js';
import { exportEnvironment } from './collector.js';
export type StackName = 'off' | 'on';
const canaryHeader = 'x-qualification-canary';

/** Random values the profile plants, plus credentials the stack issues; held only in memory. */
export class Canaries {
  readonly header = randomBytes(24).toString('hex');
  readonly suite = randomBytes(24).toString('hex');
  private readonly issued = new Set<string>();
  add(value: string): void {
    if (value.length >= 16) this.issued.add(value);
  }
  values(): string[] {
    return [this.header, this.suite, ...this.issued];
  }
  /** Adds the header canary to every API request and keeps each session cookie value it is sent. */
  fetch(): typeof fetch {
    return async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set(canaryHeader, this.header);
      const response = await fetch(input, { ...init, headers });
      const cookie = response.headers.get('set-cookie')?.split(';')[0];
      if (cookie) this.add(cookie.slice(cookie.indexOf('=') + 1));
      return response;
    };
  }
}

/** Creates one owned installation directory and its Compose project; nothing is started yet. */
export async function prepare(bundle: string, output: string, name: StackName, context: string) {
  const { f: base } = await candidate(bundle, context);
  const directory = join(output, name);
  await mkdir(directory, { mode: 0o700 });
  await writeFile(
    join(directory, 'owner.json'),
    JSON.stringify({ root: base.root, project: base.project, revision: base.revision, owner: randomUUID() }),
    { flag: 'wx', mode: 0o600 },
  );
  const override = join(directory, 'target.json');
  const targetSourceSha256 = await writeTarget(override);
  const variables = name === 'on' ? exportEnvironment(false) : {};
  return { name, base, directory, override, targetSourceSha256, f: withTarget(base, override, variables) };
}
export type Prepared = Awaited<ReturnType<typeof prepare>>;

/** Opens the started installation's session, records its owner and saves the measured suite. */
export async function openStack(stack: Prepared, canaries: Canaries) {
  const opened = await open(stack.f, canaries.fetch());
  canaries.add(opened.client.session.csrfToken);
  const installationId = opened.installation.id;
  await writeFile(
    join(stack.directory, 'installation-owner.json'),
    JSON.stringify({ project: stack.f.project, installationId }),
    { flag: 'wx', mode: 0o600 },
  );
  const saved = await saveRevision(opened.client.api, { offer: { config: configuration() } });
  const context: ProductContext = {
    context: stack.f.context,
    transport: opened.transport,
    project: stack.f.project,
    network: `${stack.f.project}-targets`,
    engineImage: stack.f.imageIds.engine!,
    controls: opened.controls,
    counts: () => counts(stack.f),
    api: opened.client.api,
    installationId,
    saved,
    budget: opened.installation.values.runDefaults.budget,
  };
  return { ...stack, opened, installationId, context };
}
export type Stack = Awaited<ReturnType<typeof openStack>>;

/** The same fixed workload as a second suite whose request carries the suite canary as a header. */
export async function canaryRevision(stack: Stack, canaries: Canaries) {
  const { api } = stack.opened.client;
  const { params, scope } = stack.context.saved;
  const config = configuration();
  config.requests = config.requests.map((request) => ({ ...request, headers: { [canaryHeader]: canaries.suite } }));
  const suite = value(await api.createSuite({ params, body: { scope, requestId: randomUUID(), name: 'Canary' } }));
  const revision = value(
    await api.createSuiteRevision({
      params: { ...params, suiteId: suite.id },
      body: {
        ...{ scope, requestId: randomUUID(), expectedVersion: suite.version },
        ...{ engineId: 'k6', configVersion: 1, config },
      },
    }),
  );
  return { ...stack.context.saved, revision };
}

/** The backend-to-agent credential, read inside the agent as its own user; never written anywhere. */
export function agentCredential(f: Fixture): string {
  const id = f.compose('ps', '-q', 'agent');
  assert(/^[a-f0-9]{64}$/.test(id));
  const program = "process.stdout.write(require('node:fs').readFileSync(process.argv[1],'utf8').trim())";
  const credential = f.docker.run([
    ...['exec', '--user', '1000:1000', id, 'node', '-e', program],
    join(f.home, 'data/config/agent-token'),
  ]);
  assert(credential.length >= 16, 'Agent credential unreadable');
  return credential;
}

export function controls(f: Fixture) {
  return controlRoles.map((role) => {
    const id = f.compose('ps', '-q', role);
    assert(/^[a-f0-9]{64}$/.test(id));
    return { role, id };
  });
}

/**
 * Restarts only the exporting stack's backend and agent with degraded queue settings, so each
 * degraded case starts with fresh diagnostics windows. Returns the context for the new containers.
 */
export async function recreateDegraded(stack: Stack): Promise<{ f: Fixture; context: ProductContext }> {
  const f = withTarget(stack.base, stack.override, exportEnvironment(true));
  f.compose('up', '-d', '--no-build', '--no-deps', '--force-recreate', 'backend', 'agent');
  await readReadyPublic((signal) => stack.opened.client.api.getInstallationSettings({ signal }));
  return { f, context: { ...stack.context, controls: controls(f) } };
}

/** The export diagnostics are fixed lines (`contracts/src/otel-export/reporting.ts`). */
export const exportLines = {
  failure: 'Beetle Lab OpenTelemetry export failed; the data was dropped',
  drop: 'Beetle Lab OpenTelemetry export queue was full; a record was dropped',
} as const;
export function lineCounts(logs: readonly string[]) {
  const count = (line: string) => logs.reduce((sum, text) => sum + text.split(line).length - 1, 0);
  return { failureLines: count(exportLines.failure), dropLines: count(exportLines.drop) };
}
/** Reads the backend and agent logs until the expected lines appear or `timeoutMs` passes. */
export async function exportDiagnostics(f: Fixture, timeoutMs: number, drop: boolean) {
  const ids = (['backend', 'agent'] as const).map((role) => f.compose('ps', '-q', role));
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const found = lineCounts(ids.map((id) => f.logs(id)));
    const complete = found.failureLines > 0 && (!drop || found.dropLines > 0);
    if (complete || performance.now() >= deadline) return found;
    await delay(1000);
  }
}
