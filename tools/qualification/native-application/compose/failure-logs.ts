/**
 * Prints a failed Compose qualification's evidence to the job log: first the failure record
 * (`failure-evidence.json`: script, phase, error, health and status at failure, runner load and
 * the last public exchanges), then each container's state and timestamped log tail. Capture
 * saved `<id>-inspect.json` and `<id>-logs.txt` in the evidence root before teardown; only the
 * service name and state are read from inspect, never its environment or mounts. A root whose
 * evidence records a pass prints one line, so its logs are never read as another run's failure.
 *
 *   node --import tsx tools/qualification/native-application/compose/failure-logs.ts <evidence-root>
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_LOG_BYTES = 32768;

interface Inspection {
  Config?: { Labels?: Record<string, string> };
  State?: { Status?: string; ExitCode?: number; OOMKilled?: boolean; Error?: string; StartedAt?: string };
  RestartCount?: number;
}
interface Exchange {
  atMs?: number;
  durationMs?: number;
  method?: string;
  route?: string;
  status?: number | null;
  code?: string | null;
  error?: string | null;
}

function describe(row: Inspection): string {
  const state = row.State ?? {};
  const facts = [
    state.Status,
    `exit=${state.ExitCode}`,
    `oom=${state.OOMKilled}`,
    `restarts=${row.RestartCount}`,
    `started=${state.StartedAt}`,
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

function read(root: string, name: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(readFileSync(join(root, name), 'utf8')) as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** UTC wall time of a harness-clock instant, from the capture's own pair of clocks. */
function wall(atMs: number | undefined, state: Record<string, unknown> | undefined): string {
  const at = typeof state?.capturedAt === 'string' ? Date.parse(state.capturedAt) : NaN;
  const base = state?.capturedAtMs;
  if (typeof atMs !== 'number' || !Number.isFinite(at) || typeof base !== 'number') return `t+${atMs ?? '?'}ms`;
  return new Date(at - (base - atMs)).toISOString().slice(11, 23) + 'Z';
}

function exchanges(record: Record<string, unknown>): string[] {
  const rows = Array.isArray(record.lastResponses) ? (record.lastResponses as Exchange[]) : [];
  const state = record.state as Record<string, unknown> | undefined;
  return rows.map(
    (row) =>
      `  ${wall(row.atMs, state)} ${row.method ?? '?'} ${row.route ?? '?'} -> ${row.error ?? row.status ?? '?'}` +
      `${row.code ? ` ${row.code}` : ''} (${row.durationMs ?? '?'}ms)`,
  );
}

/** The failure record when there is one; otherwise the older per-script evidence file. */
function failure(root: string): { text: string; passed: boolean } {
  const record = read(root, 'failure-evidence.json');
  if (record) {
    const facts = Object.entries(record).filter(([key]) => !['lastResponses', 'state', 'stack'].includes(key));
    return {
      passed: false,
      text: [
        ...facts.map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`),
        `state: ${JSON.stringify(record.state)}`,
        'last public exchanges (oldest first):',
        ...exchanges(record),
      ].join('\n'),
    };
  }
  const evidence =
    read(root, 'evidence.json') ?? read(root, 'upgrade-evidence.json') ?? read(root, 'upgrade-floor-evidence.json');
  if (!evidence) return { text: 'evidence unavailable', passed: false };
  return {
    passed: evidence.status === 'passed' && evidence.cleanupVerified === true,
    text: ['status', 'phase', 'failure', 'cause', 'cleanupFailure']
      .map((key) => `${key}: ${String(evidence[key] ?? '-')}`)
      .join('\n'),
  };
}

const root = process.argv[2];
if (!root) throw Error('usage: failure-logs.ts <evidence-root>');
const recorded = failure(root);
if (recorded.passed) {
  console.log(`${root}: passed; container logs omitted`);
} else {
  console.log(`::group::Failure record ${root}`);
  console.log(recorded.text);
  console.log('::endgroup::');
  const ids = readdirSync(root)
    .map((name) => /^([a-f0-9]{64})-(?:inspect\.json|logs\.txt)$/.exec(name)?.[1])
    .filter((id): id is string => id !== undefined);
  for (const id of [...new Set(ids)].sort()) {
    console.log(`::group::${summary(root, id)}`);
    console.log(tail(root, id));
    console.log('::endgroup::');
  }
  if (ids.length === 0) console.log(`No saved container logs in ${root}`);
}
