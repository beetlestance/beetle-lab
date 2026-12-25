import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { isAdmin } from '../../../../domain/access/index.js';
import type { Principal } from '../../../../domain/access/index.js';
import type { AccessStore } from '../../../../ports/access.js';
import type { PublishedArtifactRead } from '../../../../ports/run-artifacts.js';
import { ApiFault } from '../api-errors.js';
import { callerActor } from '../access/actor.js';
import { logUnwritten } from '../access/audit-hook.js';
import { principalOf } from '../access/context.js';
import { enforce } from '../access/enforce.js';

export type SnapshotAudit = Pick<AccessStore, 'recordAudit'>;
interface Download {
  readonly runId: string;
  readonly workspaceId: string;
  readonly range: { start: number; endExclusive: number } | undefined;
}
/**
 * Decisions 084 and 099: a heap snapshot holds the service's data, so reading the run is not enough. It needs what
 * starting a run needs, of the person's role and of a token's permissions, and an Owner or Admin where the run's
 * environment is for admins only. Undefined for every other kind of file.
 */
export function snapshotCaller(request: FastifyRequest, published: PublishedArtifactRead): Principal | undefined {
  const { snapshot } = published;
  if (!snapshot) return undefined;
  const principal = principalOf(request);
  if (!principal) throw new ApiFault('forbidden');
  enforce(principal, { name: 'createRun', need: 'ws:run' }, request);
  if (snapshot.adminsOnly && !isAdmin(principal)) throw new ApiFault('forbidden');
  return principal;
}
/**
 * Decision 099: the row is written before the first byte leaves, so a download nobody can record does not happen. A
 * restored copy keeps no audit list and gives no snapshot.
 */
export async function recordSnapshotDownload(
  audit: SnapshotAudit | undefined,
  principal: Principal,
  { record, snapshot }: PublishedArtifactRead,
  { runId, workspaceId, range }: Download,
): Promise<void> {
  if (!audit) throw new ApiFault('forbidden');
  const { artifactId, bytes } = record.artifact;
  const part = range ? `bytes ${range.start}-${range.endExclusive - 1} of ${bytes}` : `${bytes} bytes`;
  const place = snapshot?.environment ? `environment "${snapshot.environment}"` : 'no environment';
  const entry = {
    action: 'run.snapshot_download',
    targetKind: 'run',
    targetId: runId,
    workspaceId,
    detail: `heap snapshot ${artifactId}, ${place}, ${part}`,
  };
  try {
    await audit.recordAudit(callerActor(principal), entry, new Date().toISOString());
  } catch (error) {
    logUnwritten(entry.action, error, randomUUID());
    throw error;
  }
}
