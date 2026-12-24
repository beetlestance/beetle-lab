import type { Offer } from '@beetle/contracts';
import { problem } from '../../../domain/environments/index.js';
import type { RunProblem } from '../../../domain/environments/index.js';
import { allowsAgent } from '../../../domain/runs/agent-choice.js';
import type { AgentDemand } from '../../../domain/runs/agent-choice.js';
import type { SqlConnection } from './connection.js';
import type { Settings } from './settings.js';
import { storedJson } from './stored-values.js';

/** Whether a configuration names a secret Lab stores, which only a current Docker agent can be given. */
export const needsStoredSecrets = (secrets: unknown): boolean =>
  Array.isArray(secrets) && secrets.some((secret) => (secret as { provider?: unknown }).provider === 'lab');

export function runNeedsStoredSecrets(db: SqlConnection, runId: string): boolean {
  const row = db.prepare('SELECT offer_json FROM attempts WHERE run_id=? LIMIT 1').get(runId);
  if (typeof row?.offer_json !== 'string') return false;
  return (storedJson(row.offer_json) as Offer).secretReferences?.some((ref) => ref.provider === 'lab') === true;
}
/**
 * Refused at the start when every connected agent that could take the run cannot receive secrets. An agent that is not
 * connected says nothing: the run waits, and dispatch never gives it to one that cannot.
 */
export function secretAgentProblems(db: SqlConnection, settings: Settings, demand: AgentDemand): RunProblem[] {
  const rows = db
    .prepare(
      `SELECT id,kind,journal_authority,labels_json,owner_user_id FROM agents WHERE draining=0 AND revoked_at IS NULL`,
    )
    .all();
  const seen = rows.flatMap((row) => {
    const agent = {
      id: row.id as string,
      ownerUserId: (row.owner_user_id as string | null) ?? null,
      labels: JSON.parse(row.labels_json as string) as string[],
    };
    if (!allowsAgent(agent, demand)) return [];
    const runtime =
      row.kind === 'bundled'
        ? settings.capacity().runtime
        : settings.remoteRuntime((row.journal_authority as string | null) ?? '');
    return runtime ? [runtime] : [];
  });
  if (!seen.length || seen.some((runtime) => runtime.labSecrets)) return [];
  const message = 'No connected agent for this run can receive secrets: it takes a Docker agent of this release';
  return [problem('secret_unsupported', '/runOn', message)];
}
