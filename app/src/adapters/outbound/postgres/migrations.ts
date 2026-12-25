import { environmentSecretStepSql } from './steps/step073.js';
import { accountEnvironmentStepSql } from './steps/step074.js';
import { suiteDeletionStepSql } from './steps/step075.js';
import { organizationRoleStepSql } from './steps/step076.js';
import { POSTGRES_BASELINE_SCHEMA_VERSION } from './baseline/index.js';
import type { PostgresConnection } from './connection.js';
import { setAsideClearancesSql } from './baseline/set-asides.js';
import { outputHeaderCpuWaitSql, outputHeaderFunctionReplaceSql } from './baseline/after-c.js';
import { chartJobsSql } from './baseline/chart-jobs.js';
import { liveHistorySql } from './baseline/live-history.js';
import { step054Sql } from './steps/step054.js';
import { runtimeLostSql } from './steps/step059.js';
import { accessStepSql } from './steps/step061.js';
import { attributionStepSql } from './steps/step062.js';
import { closureViewsSql } from './steps/step063.js';
import { manageTokensStepSql } from './steps/step065.js';
import { hostStepSql } from './steps/step066.js';
import { agentSizeStepSql } from './steps/step067.js';
import { tokenPermissionStepSql } from './steps/step068.js';
import { connectionStepSql } from './steps/step069.js';
import { agentOwnerStepSql, runChoiceStepSql } from './steps/step070.js';
import { damagedCopiesStepSql } from './steps/step071.js';
import { environmentExportStepSql, environmentRunStepSql, environmentStepSql } from './steps/step072.js';
import { agentTablesSql } from './baseline/agents.js';
import { executionLimitFunctionSql } from './baseline/execution.js';
import { markerFundingFunctionSql, workspaceBusyFunctionSql } from './baseline/namespaces.js';
import { cleanupControlFunctionSql } from './baseline/settlement.js';
import { revocationTerminalSql } from './baseline/after-c.js';

/**
 * The PostgreSQL metadata migration chain (decision 067). A fresh database is created at the
 * baseline's number directly (`baseline/`); an older one is carried forward by these steps, each
 * from `to - 1` to `to`, never edited once released. Both upgrade paths run the chain inside one
 * transaction: the schema copy migrates its copy, and an in-place upgrade (no `CREATE` on the
 * database) migrates the bound schema itself, so a failure must leave the schema exactly as it was.
 * A step may therefore hold only statements PostgreSQL runs inside a transaction block:
 * `nonTransactionalStatement` names any other, and the runner refuses it.
 *
 * The floor is 53: 3.0.0's baseline, the oldest schema a PostgreSQL installation was created at.
 */
export interface PostgresMigration {
  /** The schema number after the step; the step runs on schema `to - 1`. */
  readonly to: number;
  /** Plain PostgreSQL, run untranslated on the session's schema (`search_path`). */
  readonly sql: string;
}

/** The oldest schema number any PostgreSQL installation holds: 3.0.0's baseline. */
export const POSTGRES_MIGRATION_FLOOR = 53;

export const postgresMigrations: readonly PostgresMigration[] = [
  // SQLite migration 054 (decision 064): set-aside attempts, frozen as the schema-54 baseline made them.
  { to: 54, sql: step054Sql },
  // SQLite migration 055 (decision 066): the advisory admission wait may be `cpu_unavailable`.
  { to: 55, sql: outputHeaderCpuWaitSql },
  // SQLite migration 056 is an empty step that keeps the numbering contiguous.
  { to: 56, sql: 'SELECT 1;' },
  // SQLite migration 057 (decision 064): set-aside clearances; the marker's delete now needs one.
  // The baseline's own clearance script, created after the old unconditional refusal is dropped.
  { to: 57, sql: `DROP TRIGGER attempt_set_aside_retained ON attempt_set_asides;\n${setAsideClearancesSql}` },
  // SQLite migration 058 (decisions 065 and 073): the stopped-run chart worker's queue and results.
  { to: 58, sql: chartJobsSql },
  // SQLite migration 059 (decision 075): a run may close as `runtime_lost`.
  { to: 59, sql: runtimeLostSql },
  // SQLite migration 060 (decision 076): the interim history of a run that is still going.
  { to: 60, sql: liveHistorySql },
  // SQLite migration 061 (decision 077): multi-user access; the 052 owner and the 053 token carry over.
  { to: 61, sql: accessStepSql },
  // SQLite migration 062 (decision 077): who created each resource.
  { to: 62, sql: attributionStepSql },
  // SQLite migration 063: a run the agent stopped on its own shutdown closes instead of staying `finalizing`.
  { to: 63, sql: closureViewsSql },
  // SQLite migration 064 (decision 078): agents and label requirements, and the two counts of held
  // executions and the two capacity guards that leave a revoked agent's out; the wait `engine_image_missing`.
  {
    to: 64,
    sql: `${agentTablesSql}${executionLimitFunctionSql}${workspaceBusyFunctionSql}${revocationTerminalSql}${cleanupControlFunctionSql}${markerFundingFunctionSql}${outputHeaderFunctionReplaceSql}`,
  },
  // SQLite migration 065 (decision 079): "Can manage" on a token, and the token an audit row was made with.
  { to: 65, sql: manageTokensStepSql },
  // SQLite migration 066: where each run ran, recorded at its claim.
  { to: 66, sql: hostStepSql },
  // SQLite migration 067: the most one run can hold on each agent.
  { to: 67, sql: agentSizeStepSql },
  // SQLite migration 068 (decision 081): a token's permissions in place of "Can manage".
  { to: 68, sql: tokenPermissionStepSql },
  // SQLite migration 069 (decision 082): browser sign-in connections and their registered clients.
  { to: 69, sql: connectionStepSql },
  // SQLite migration 070 (decision 083): a personal agent's owner and a run's chosen agent.
  { to: 70, sql: `${agentOwnerStepSql}${runChoiceStepSql}` },
  { to: 71, sql: damagedCopiesStepSql },
  // SQLite migration 072: environments, a revision's environment part and the environment of a run or export.
  { to: 72, sql: `${environmentStepSql}${environmentRunStepSql}${environmentExportStepSql}` },
  // SQLite migration 073: secrets of an environment (decision 088).
  { to: 73, sql: environmentSecretStepSql },
  // SQLite migration 074: the protected environments a service account may run (decision 094).
  { to: 74, sql: accountEnvironmentStepSql },
  // SQLite migration 075: deleting one suite (decision 096).
  { to: 75, sql: suiteDeletionStepSql },
  // SQLite migration 076: roles on an organisation (decision 100).
  { to: 76, sql: organizationRoleStepSql },
];

export class PostgresMigrationError extends Error {
  /**
   * `non_transactional`: a step holds a statement that cannot run in a transaction block;
   * `version`: the schema is outside the floor to the target, or the chain has a gap;
   * `step_failed`: a step's statement failed (the transaction rolls it back).
   */
  constructor(
    readonly reason: 'non_transactional' | 'version' | 'step_failed',
    options?: { cause?: unknown },
  ) {
    super('PostgreSQL metadata migration refused', options);
    this.name = 'PostgresMigrationError';
  }
}

/**
 * Statements PostgreSQL refuses inside a transaction block, or whose effect a transaction cannot
 * contain: transaction control, `CONCURRENTLY` index work, `VACUUM`, database and tablespace
 * DDL, `ALTER SYSTEM`, subscriptions, whole-database `REINDEX` and `CLUSTER`, `DISCARD ALL`, and
 * `ALTER TYPE … ADD VALUE` (its new value cannot be used before the transaction commits).
 */
const NON_TRANSACTIONAL: readonly RegExp[] = [
  /^(BEGIN|COMMIT|ROLLBACK|END|ABORT|START\s+TRANSACTION|SAVEPOINT|RELEASE|PREPARE\s+TRANSACTION)\b/iu,
  /\bCONCURRENTLY\b/iu,
  /^VACUUM\b/iu,
  /^(CREATE|DROP|ALTER)\s+(DATABASE|TABLESPACE|SUBSCRIPTION)\b/iu,
  /^ALTER\s+SYSTEM\b/iu,
  /^REINDEX\s+(\([^)]*\)\s*)?(DATABASE|SYSTEM)\b/iu,
  /^CLUSTER\s*$/iu,
  /^DISCARD\s+ALL\b/iu,
  /^ALTER\s+TYPE\b[\s\S]*\bADD\s+VALUE\b/iu,
];

/** `sql` without comments and string literals, split into statements (no dollar-quoted bodies). */
function statements(sql: string): string[] {
  const plain = sql
    .replace(/--[^\n]*/gu, ' ')
    .replace(/\/\*[\s\S]*?\*\//gu, ' ')
    .replace(/'(?:[^']|'')*'/gu, "''");
  return plain
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean);
}

/** The first statement of `sql` that cannot run inside a transaction block, if any. */
export function nonTransactionalStatement(sql: string): string | undefined {
  if (/\$[A-Za-z_]*\$/u.test(sql)) {
    // A dollar-quoted body (a function) is opaque here; only its outer statement is checked.
    return statements(sql.replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/gu, "''")).find(refused);
  }
  return statements(sql).find(refused);
}
const refused = (statement: string) => NON_TRANSACTIONAL.some((pattern) => pattern.test(statement));

/** The steps from schema `from` to `target`, in order; a gap or an out-of-range number refuses. */
export function migrationPath(
  from: number,
  target: number = POSTGRES_BASELINE_SCHEMA_VERSION,
  chain: readonly PostgresMigration[] = postgresMigrations,
): readonly PostgresMigration[] {
  if (!Number.isSafeInteger(from) || from < POSTGRES_MIGRATION_FLOOR || from > target)
    throw new PostgresMigrationError('version');
  const steps = chain.filter((step) => step.to > from && step.to <= target);
  if (steps.some((step, index) => step.to !== from + index + 1) || from + steps.length !== target)
    throw new PostgresMigrationError('version');
  return steps;
}

type Native = Pick<PostgresConnection, 'queryNative' | 'execNative'>;

/**
 * Runs the steps from `from` to `target` on the session's schema and records each number in
 * `beetle_meta`. The caller holds the transaction; any refusal or failure is thrown for it to roll
 * back. Returns the number of steps run.
 */
export function runPostgresMigrations(
  db: Native,
  from: number,
  target: number = POSTGRES_BASELINE_SCHEMA_VERSION,
  chain: readonly PostgresMigration[] = postgresMigrations,
): number {
  const steps = migrationPath(from, target, chain);
  if (steps.some((step) => nonTransactionalStatement(step.sql) !== undefined))
    throw new PostgresMigrationError('non_transactional');
  for (const step of steps) {
    try {
      db.execNative(step.sql);
      db.queryNative('UPDATE beetle_meta SET schema_version=$1::bigint WHERE id=1', [step.to]);
    } catch (cause) {
      throw new PostgresMigrationError('step_failed', { cause });
    }
  }
  return steps.length;
}
