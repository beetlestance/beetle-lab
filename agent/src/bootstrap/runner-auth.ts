import { parseTaskRunnerSettings } from '../engine-provider/index.js';
import type { EngineProviderSettings } from '../engine-provider/index.js';
import { readPrivateFile } from '../providers/index.js';

const VALUE = 'BEETLE_TASK_RUNNER_AUTH_HEADER';
const FILE = 'BEETLE_TASK_RUNNER_AUTH_HEADER_FILE';
type Environment = Readonly<Record<string, string | undefined>>;
/** Both names set, or a value that cannot be a header: the start failure reports the code, never the value. */
const invalid = () => Object.assign(new Error('task_runner_auth'), { code: 'task_runner_auth' });

async function fromFile(path: string, signal?: AbortSignal): Promise<string> {
  const bytes = await readPrivateFile(path, 2050, signal);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r?\n$/u, '');
}
/**
 * The `task-runner` `Authorization` header read at start and never written down: `_FILE` names a private file
 * (0600, owned by the agent's user), the plain name holds the value. Either replaces `authHeader` in `agent.json`;
 * with neither set, `agent.json` is used as it is.
 */
export async function withRunnerAuth(
  settings: EngineProviderSettings,
  environment: Environment,
  signal?: AbortSignal,
): Promise<EngineProviderSettings> {
  const value = environment[VALUE] || undefined;
  const file = environment[FILE] || undefined;
  if (settings.provider !== 'task-runner' || (value === undefined && file === undefined)) return settings;
  if (value !== undefined && file !== undefined) throw invalid();
  const authHeader = value ?? (await fromFile(file!, signal));
  const taskRunner = parseTaskRunnerSettings({ ...settings.taskRunner, authHeader });
  if (!taskRunner) throw invalid();
  return { ...settings, taskRunner };
}
