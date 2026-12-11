/**
 * Prints a failed Compose qualification's container states and log tails to the job log.
 * It prints the evidence phase, failure and cause first. Cleanup already saved
 * `<id>-inspect.json` and `<id>-logs.txt` (last 100 lines) in the
 * evidence root; only the service name and state are read from inspect, never its
 * environment or mounts.
 *
 *   node --import tsx tools/qualification/native-application/compose/failure-logs.ts <evidence-root>
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_LOG_BYTES = 32768;

interface Inspection {
  Config?: { Labels?: Record<string, string> };
  State?: { Status?: string; ExitCode?: number; OOMKilled?: boolean; Error?: string };
  RestartCount?: number;
}

function describe(row: Inspection): string {
  const state = row.State ?? {};
  const facts = [
    state.Status,
    `exit=${state.ExitCode}`,
    `oom=${state.OOMKilled}`,
    `restarts=${row.RestartCount}`,
    ...(state.Error ? [`error=${state.Error}`] : []),
  ];
  return `${row.Config?.Labels?.['com.docker.compose.service'] ?? 'unknown'}: ${facts.join(' ')}`;
}

function summary(root: string, id: string): string {
  try {
    const [row] = JSON.parse(readFileSync(join(root, `${id}-inspect.json`), 'utf8')) as Inspection[];
    return `${id.slice(0, 12)} ${row ? describe(row) : 'inspect empty'}`;
  } catch {
    return `${id.slice(0, 12)} inspect unavailable`;
  }
}

function tail(root: string, id: string): string {
  try {
    const text = readFileSync(join(root, `${id}-logs.txt`), 'utf8');
    return text.length > MAX_LOG_BYTES ? text.slice(-MAX_LOG_BYTES) : text;
  } catch {
    return '(logs unavailable)';
  }
}

function failure(root: string): string {
  try {
    const evidence = JSON.parse(readFileSync(join(root, 'evidence.json'), 'utf8')) as Record<string, unknown>;
    return ['phase', 'failure', 'cause'].map((key) => `${key}: ${String(evidence[key] ?? '-')}`).join('\n');
  } catch {
    return 'evidence unavailable';
  }
}

const root = process.argv[2];
if (!root) throw Error('usage: failure-logs.ts <evidence-root>');
console.log(failure(root));
const ids = readdirSync(root)
  .map((name) => /^([a-f0-9]{64})-(?:inspect\.json|logs\.txt)$/.exec(name)?.[1])
  .filter((id): id is string => id !== undefined);
for (const id of [...new Set(ids)].sort()) {
  console.log(`::group::${summary(root, id)}`);
  console.log(tail(root, id));
  console.log('::endgroup::');
}
if (ids.length === 0) console.log(`No saved container logs in ${root}`);
