/** The pinned OpenTelemetry Collector this profile exports to, and the export settings it gives the stack. */
import assert from 'node:assert/strict';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { dockerCommand } from '../overhead/engine.js';
/** Core distribution 0.167.0 (OTLP receiver and file exporter), multi-arch index pinned by digest. */
export const collectorImage =
  'otel/opentelemetry-collector:0.167.0@sha256:5aa3a4501ec3748a48ec7bc1558ce8803d8250f3f859cd8fbc789f3f771dac83';
export const collectorLabel = 'dev.beetle.qualification.collector';
const alias = 'otel-collector';
export const exportFileName = 'otlp.jsonl';
const config = `receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318
exporters:
  file:
    path: /out/${exportFileName}
    format: json
    flush_interval: 1s
service:
  telemetry:
    metrics:
      level: none
  pipelines:
    metrics: {receivers: [otlp], exporters: [file]}
    traces: {receivers: [otlp], exporters: [file]}
    logs: {receivers: [otlp], exporters: [file]}
`;

/**
 * Standard OTLP settings only (decisions 045 and 054). Metrics every 5 s instead of the 60 s
 * default, so each measured trial carries several exports. `degraded` lowers the trace and log
 * queues to 16 so a slow collector must fill them: drops are then expected and counted.
 */
export function exportEnvironment(degraded: boolean): Record<string, string> {
  const small = { MAX_QUEUE_SIZE: '16', MAX_EXPORT_BATCH_SIZE: '8' };
  return {
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://${alias}:4318`,
    OTEL_METRIC_EXPORT_INTERVAL: '5000',
    OTEL_RESOURCE_ATTRIBUTES: 'deployment.environment.name=qualification',
    ...(degraded
      ? Object.fromEntries(
          ['BSP', 'BLRP'].flatMap((signal) =>
            Object.entries(small).map(([key, value]) => [`OTEL_${signal}_${key}`, value]),
          ),
        )
      : {}),
  };
}
export const expectedEnvironmentName = 'qualification';

async function docker(context: string, args: string[], timeoutMs = 30000): Promise<string> {
  const result = await dockerCommand({ context, args, timeoutMs });
  assert.equal(result.code, 0, `Collector docker ${args[0]} failed`);
  return result.output.trim();
}

/** The project's internal `control` network, the only one the backend and agent are on. */
async function controlNetwork(context: string, project: string): Promise<string> {
  const listed = await docker(context, [
    ...['network', 'ls', '-q', '--no-trunc'],
    ...['--filter', `label=com.docker.compose.project=${project}`],
    ...['--filter', 'label=com.docker.compose.network=control'],
  ]);
  const ids = listed.split('\n').filter(Boolean);
  assert(ids.length === 1 && /^[a-f0-9]{64}$/.test(ids[0]!), 'Control network missing');
  return ids[0]!;
}

async function ready(context: string, id: string): Promise<void> {
  const deadline = performance.now() + 30000;
  while (performance.now() < deadline) {
    if ((await docker(context, ['logs', id])).includes('Everything is ready')) return;
    await delay(250);
  }
  throw Error('Collector readiness deadline');
}

/**
 * Creates the task-owned collector folder (run.ts passes `<output>/collector`, which nothing
 * else creates; 3.0.0 failed here with ENOENT), its export folder writable by the image's
 * user 10001, and the read-only config file. A pre-existing folder is refused, not reused.
 */
export async function prepareCollectorFolder(directory: string) {
  const out = join(directory, 'out');
  const file = join(directory, 'config.yaml');
  await mkdir(directory, { mode: 0o700 });
  await mkdir(out, { mode: 0o700 });
  // The image runs as 10001; only this task-owned folder is writable for it.
  await chmod(out, 0o777);
  await writeFile(file, config, { flag: 'wx', mode: 0o644 });
  return { out, file };
}

/**
 * Runs the collector beside the stack on its control network, read-only and without
 * capabilities. It writes every received batch as one OTLP/JSON line to a task-owned folder.
 */
export async function startCollector(input: { context: string; project: string; directory: string }) {
  const { context, project, directory } = input;
  assert(/^beetle-qual-[a-f0-9]{8}$/.test(project));
  await docker(context, ['pull', '--quiet', collectorImage], 300000);
  const { out, file } = await prepareCollectorFolder(directory);
  const id = await docker(context, [
    ...['run', '-d', '--pull', 'never', '--name', `${project}-collector`],
    ...['--label', `${collectorLabel}=${project}`, '--network', await controlNetwork(context, project)],
    ...['--network-alias', alias, '--read-only', '--cap-drop', 'ALL'],
    ...['--security-opt', 'no-new-privileges:true', '--cpus', '1', '--memory', '256m', '--pids-limit', '64'],
    ...['--mount', `type=bind,source=${file},target=/etc/otelcol/config.yaml,readonly`],
    ...['--mount', `type=bind,source=${out},target=/out`, collectorImage],
  ]);
  assert(/^[a-f0-9]{64}$/.test(id), 'Collector did not start');
  await ready(context, id);
  return { id, exportFile: join(out, exportFileName) };
}

/** Slow: a paused collector still accepts connections but never answers, so requests time out. */
export async function setCollector(context: string, id: string, action: 'pause' | 'unpause' | 'stop') {
  assert(/^[a-f0-9]{64}$/.test(id));
  await docker(context, action === 'stop' ? ['stop', '--time', '2', id] : [action, id]);
}

/** Removes only collectors labelled for this project; used before Compose teardown and by cleanup. */
export async function removeCollectors(context: string, project: string): Promise<number> {
  const label = `${collectorLabel}=${project}`;
  const ids = (await docker(context, ['ps', '-aq', '--no-trunc', '--filter', `label=${label}`]))
    .split('\n')
    .filter(Boolean);
  assert(ids.length <= 2 && ids.every((id) => /^[a-f0-9]{64}$/.test(id)));
  if (ids.length) await docker(context, ['rm', '-f', ...ids]);
  assert.equal(await docker(context, ['ps', '-aq', '--filter', `label=${label}`]), '');
  return ids.length;
}
