import { releaseEarlyStop } from './early-stop.js';
import { createStorageFailureExit } from './storage-failure.js';
import { reportFailure, startupFailureMessage } from './failure.js';
import { openAgentRuntime } from './index.js';
import type { AgentRuntime } from './index.js';
import { loadAgentConfiguration } from './configuration.js';
import { startAgentLink } from '../link/index.js';
import { startOtelExport } from '@beetle/contracts/otel-export';
import type { OtelExportHandle } from '@beetle/contracts/otel-export';

process.umask(0o077);
const abort = new AbortController();
let providerClose: (() => Promise<void>) | undefined;
let runtime: AgentRuntime | undefined;
let closing: Promise<void> | undefined;
let telemetry: OtelExportHandle | undefined;
let link: { close(): void } | null = null;
function stop(): Promise<void> {
  if (closing) return closing;
  closing = Promise.resolve().then(async () => {
    await loading.catch(() => undefined);
    // Bounded and never rejects, so export cannot hold or fail cleanup.
    await telemetry?.close();
    link?.close();
    const outcomes = await Promise.allSettled([runtime?.close(), providerClose?.()]);
    if (outcomes.some((value) => value.status === 'rejected')) throw new Error('Agent cleanup incomplete');
  });
  abort.abort();
  return closing;
}
const fatalStorage = createStorageFailureExit(stop);
function storageFailure(error: unknown): void {
  fatalStorage(error);
}
function signal(): void {
  void stop().catch((error) => {
    reportFailure('shutdown_failed', error);
    // Every close has settled; what failed is in the Journal for the next agent. Staying up until Docker's kill
    // would outlast the 30 s that running engines wait for an agent.
    process.exit(1);
  });
}
process.once('SIGINT', signal);
process.once('SIGTERM', signal);
// A stop caught by the container entry before this bundle was parsed.
if (releaseEarlyStop()) signal();
const loading = Promise.resolve().then(async () => {
  const loaded = await loadAgentConfiguration(process.env, new URL('./worker.js', import.meta.url), abort.signal);
  providerClose = loaded.close;
  if (abort.signal.aborted) return;
  runtime = await openAgentRuntime({ ...loaded.runtime, onStorageFailure: storageFailure });
  if (abort.signal.aborted) return;
  await runtime.server.listen({ ...loaded.listen });
  // Decision 078: a remote agent dials its backend; the bundled agent has no link file.
  const statePath = process.env.BEETLE_AGENT_LINK_FILE;
  if (statePath) {
    const { port } = loaded.listen;
    const log = (line: string) => void process.stdout.write(`${line}\n`);
    link = await startAgentLink({ statePath, port, log, credential: loaded.runtime.credential });
    if (!link) throw new Error('Agent link state is missing; run the agent setup');
  }
  const opened = runtime;
  // Decisions 045 and 054: with no OTLP endpoint set, the export bundle is never loaded.
  telemetry = await startOtelExport(process.env, async (signals) =>
    (await import('./otel-export.js')).startAgentExport(signals, opened),
  );
});
try {
  await loading;
  if (abort.signal.aborted) await stop();
} catch (error) {
  reportFailure('startup_failed', error);
  await stop().catch((cleanup) => {
    reportFailure('shutdown_failed', cleanup);
  });
  process.stderr.write(startupFailureMessage(error));
  process.exitCode = 1;
}
