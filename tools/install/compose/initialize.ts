/** Ordinary setup: provision a new home, or check an existing one, upgrade it and apply its requested run time. */
import { raiseRunTime, resumeRunTime } from '../capacity/run-time.js';
import { inspectReadyConfiguration, provisionFreshInstallation } from '../index.js';
import { RunTimeRefusedError } from '../types.js';
import type { ProvisionContext, ProvisionRequest } from '../types.js';
import { settleFencedStart } from './fenced-start.js';
import type { ComposeGate } from './gate.js';
import type { ComposeHome } from './home.js';
import { reportMetadataStore } from './metadata.js';
import { MIGRATE, migrateOnStart, migrateOnStartOr } from './migrate-on-start.js';
import { explainUpgradeRequired } from './previous.js';

export async function initialize(input: {
  fresh: boolean;
  home: ComposeHome;
  homePath: string;
  gate: ComposeGate;
  request: ProvisionRequest;
  context: ProvisionContext;
  upgradeOnStart: Parameters<typeof migrateOnStart>[0];
  retryUpgrade: string | undefined;
  /** Decision 090: `BEETLE_MAX_RUN_TIME`; a new installation already allows any value it may take. */
  maxRunMs: number | undefined;
}) {
  const { fresh, home, gate, request, context } = input;
  if (fresh) {
    await home.clearEmptySkeleton();
    const installed = await provisionFreshInstallation(request, context);
    await gate.ready(installed.installationId);
    reportMetadataStore(installed.metadataStore);
    const report = installed.metadataStore ? { metadataStore: installed.metadataStore } : {};
    return { installationId: installed.installationId, status: 'created', ...report };
  }
  await resumeRunTime(request, context);
  const ready = await inspectReadyConfiguration(request, context).catch((error: unknown) =>
    explainUpgradeRequired(input.homePath, request.root, error).catch(migrateOnStartOr(input.retryUpgrade)),
  );
  // An upgrade on start finishes first: one that fails leaves the run time as it was.
  const result = ready === MIGRATE ? await migrateOnStart(input.upgradeOnStart) : await settled(input, ready);
  const runTime = await raiseRunTime(request, input.maxRunMs, context).catch(afterUpgrade(ready === MIGRATE));
  return runTime === 'raised' ? { ...result, runTime } : result;
}

/**
 * An upgrade carries an unfinished input upload across; this change cannot. Once upgraded, the old release
 * cannot come back by removing the variable, so the services start and the next deploy applies it.
 */
const afterUpgrade = (upgraded: boolean) => (error: unknown) => {
  if (!upgraded || !(error instanceof RunTimeRefusedError) || error.code !== 'upgrade_blocked') throw error;
  process.stderr.write('The upgrade is done, but BEETLE_MAX_RUN_TIME waits for unfinished work: deploy again.\n');
  return 'unchanged' as const;
};

async function settled(
  input: { homePath: string; gate: ComposeGate; request: ProvisionRequest; context: ProvisionContext },
  installed: Awaited<ReturnType<typeof inspectReadyConfiguration>>,
) {
  const { gate, request, context } = input;
  gate.matchInstallation(installed.installationId);
  if (installed.upgrade !== 'awaiting_activation')
    return { installationId: installed.installationId, status: 'unchanged' };
  const status = await settleFencedStart({ home: input.homePath, request, context });
  return { installationId: installed.installationId, status };
}
