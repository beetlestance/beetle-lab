/** The agent's journal and installation state, created once on a remote host (decision 078). */
import { lstat, open } from 'node:fs/promises';
import { installationStatePath, loadAgentConfiguration } from '../../../agent/src/bootstrap/index.js';
import { initializeInstallationState, openServingState } from '../../../agent/src/installation-state/index.js';
import { openJournal } from '../../../agent/src/journal/index.js';
import { SetupRefusal } from './host.js';

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}
/** Returns the journal authority the backend binds this agent's runs to. */
export async function journalAuthority(configPath: string, journalPath: string, workerUrl: URL): Promise<string> {
  const fresh = !(await exists(journalPath));
  if (fresh) await (await open(journalPath, 'wx', 0o600)).close();
  const loaded = await loadAgentConfiguration({ BEETLE_AGENT_CONFIG_FILE: configPath }, workerUrl);
  const { runtime } = loaded;
  try {
    const statePath = installationStatePath(runtime.journal.path);
    const gate = fresh ? initializeInstallationState(statePath) : openServingState(statePath);
    try {
      const journal = await openJournal(runtime.journal);
      try {
        const authority = await journal.journalAuthority();
        if (fresh) {
          const profiles = runtime.catalog.engines.map((engine) => engine.approved);
          await journal.admission({ kind: 'configure', configuration: { ...runtime.configuration, profiles } });
          (gate as ReturnType<typeof initializeInstallationState>).complete(authority);
        }
        return authority;
      } finally {
        await journal.close();
      }
    } finally {
      gate.close();
    }
  } catch (cause) {
    throw new SetupRefusal(
      'The agent journal on this host cannot be used (is the agent still running?). A new agent needs an empty data volume.',
      { cause },
    );
  } finally {
    await loaded.close();
  }
}
