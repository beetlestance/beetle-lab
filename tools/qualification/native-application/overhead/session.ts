import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join, resolve } from 'node:path';
import { exportContentPath } from '@beetle/contracts/api';
import { UnixDockerTransport } from '../../../../agent/src/backends/docker/index.js';
import { automaticSession, exportReady, hash, readContent, readReadyPublic } from '../compose/public.js';
import { readyContent } from '../compose/content-readiness.js';
import { composeProcesses } from '../compose/process.js';
import type { Fixture } from '../compose/fixture.js';
import { saveRevision, value } from '../public-api.js';
import { configuration } from '../telemetry/config.js';
import { controlRoles } from './aggregate.js';
const maximumScriptBytes = 4194304;

/** Release qualification runs the distributed installation file instead of the source one. */
function composeFile(): string {
  const file = process.env.BEETLE_QUALIFICATION_COMPOSE;
  if (file === undefined) return resolve('docker-compose.yml');
  assert(isAbsolute(file));
  return file;
}

/**
 * The fixture's own Compose files plus this profile's target override. `variables` reach
 * Compose's environment, which passes the set `OTEL_*` ones through (the collector profile).
 */
export function withTarget(f: Fixture, override: string, variables: Readonly<Record<string, string>> = {}): Fixture {
  const files = [composeFile(), join(f.root, 'target.json'), override].flatMap((file) => ['--file', file]);
  const args = ['compose', '--project-name', f.project, '--env-file', join(f.root, 'compose.env'), ...files];
  return { ...f, ...composeProcesses(f.context, args, f.root, variables) };
}

export async function open(f: Fixture, transport?: typeof fetch) {
  const client = await automaticSession(f.origin, transport, 2048);
  const installation = await readReadyPublic((signal) => client.api.getInstallationSettings({ signal }));
  const controls = controlRoles.map((role) => {
    const id = f.compose('ps', '-q', role);
    assert(/^[a-f0-9]{64}$/.test(id));
    return { role, id };
  });
  const endpoint = f.docker.run(['context', 'inspect', f.context, '--format', '{{.Endpoints.docker.Host}}']);
  assert(endpoint.startsWith('unix://'));
  return { client, installation, controls, transport: new UnixDockerTransport(endpoint.slice(7)) };
}
export type Opened = Awaited<ReturnType<typeof open>>;

/**
 * Saves the fixed workload and exports it through the product's own standalone export, so
 * the bare trials run the script the product generates for that revision, not a hand copy.
 */
export async function workload(opened: Opened) {
  const { api } = opened.client;
  const saved = await saveRevision(api, { offer: { config: configuration() } });
  const profiles = value(await api.getExportProfiles({ params: saved.params })).profiles;
  assert(profiles.includes('k6-local'), 'k6-local export profile missing');
  const params = { ...saved.params, revisionId: saved.revision.id };
  const accepted = value(
    await api.createExport({
      params,
      body: {
        scope: saved.scope,
        requestId: randomUUID(),
        revisionId: saved.revision.id,
        engineProfile: 'k6-local',
        budget: opened.installation.values.runDefaults.budget,
        executionPolicy: { mode: 'parallel', preferIdle: false },
        options: { scriptTimeoutMs: 60000, maximumBuildBytes: maximumScriptBytes },
      },
    }),
  );
  const selection = { ...saved.params, exportId: accepted.id };
  const job = await exportReady(api, selection);
  assert(job.artifact);
  const path = exportContentPath(selection);
  const script = await readContent(
    await readyContent((signal) => opened.client.content(path, {}, signal)),
    maximumScriptBytes,
  );
  assert.equal(script.length, job.artifact.bytes);
  assert.equal(hash(script), job.artifact.sha256);
  return { saved, script, scriptSha256: job.artifact.sha256 };
}
