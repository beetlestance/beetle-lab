import { createStorageFailureExit } from './storage-failure.js';
import { watchAgentRuntime } from './agent-failure.js';
import { reportFailure, startupFailureMessage } from './failure.js';
import { openApplication } from './api.js';
import { loadBackendConfiguration } from './configuration.js';
import { startOtelExport } from '@beetle/contracts/otel-export';
import type { OtelExportHandle } from '@beetle/contracts/otel-export';

// This entrypoint is bundled beside the metadata worker.
process.umask(0o077);
type Application = Awaited<ReturnType<typeof openApplication>>;
let application: Application | undefined;
let opening: Promise<Awaited<ReturnType<typeof openApplication>>> | undefined;
let stopping = false;
let shutdown: Promise<void> | undefined;
let telemetry: OtelExportHandle | undefined;
function stop(): Promise<void> {
  stopping = true;
  shutdown ??= Promise.resolve().then(async () => {
    await opening?.catch(() => undefined);
    await telemetry?.close();
    await application?.close();
  });
  return shutdown;
}
const fatalStorage = createStorageFailureExit(stop);
function storageFailure(error: unknown): void {
  fatalStorage(error);
}
function signal(): void {
  void stop().catch((error) => {
    reportFailure('shutdown_failed', error);
    process.exitCode = 1;
  });
}
/** Decisions 045 and 054: with no OTLP endpoint set, the export bundle is never loaded. */
async function startTelemetry(opened: Application, release: string | undefined): Promise<void> {
  telemetry = await startOtelExport(process.env, async (signals) =>
    (await import('./otel-export.js')).startBackendExport(signals, opened.installationStatus, release),
  );
  if (stopping) await telemetry?.close();
}
process.once('SIGINT', signal);
process.once('SIGTERM', signal);
try {
  const options = await loadBackendConfiguration(process.env, new URL('./worker.js', import.meta.url));
  if (!stopping) {
    opening = openApplication({ ...options.application, onStorageFailure: storageFailure });
    application = await opening;
    if (stopping) await application.close();
    else {
      // Fastify augments its listen options; retain our immutable configuration.
      await application.server.listen({ ...options.listen });
      const opened = application;
      watchAgentRuntime(
        () => opened.runtimeState(),
        (failure) => fatalStorage(failure, 'agent_failed'),
      );
      if (stopping) await application.close();
      else if (options.application.localAccess === 'automatic')
        process.stdout.write('Beetle Lab local access ready. Open the configured URL.\n');
      else process.stdout.write(`Beetle Lab local startup token: ${application.bootstrapToken}\n`);
      if (!stopping) await startTelemetry(opened, options.application.release);
    }
  }
} catch (error) {
  reportFailure('startup_failed', error);
  await stop().catch((cleanup) => {
    reportFailure('shutdown_failed', cleanup);
  });
  process.stderr.write(startupFailureMessage(error));
  process.exitCode = 1;
}
