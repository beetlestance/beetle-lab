import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  METADATA_SCHEMA_VERSION,
  readColdPublishedArtefacts,
} from '../../../app/src/adapters/outbound/sqlite/cold-inspection/index.js';
import type { ArtefactCursor, ArtefactPage } from '../../../app/src/adapters/outbound/sqlite/cold-inspection/index.js';
import { MoveBlockedError, ProvisionError } from '../types.js';
import type { Captured } from '../src/capture.js';
import { paths } from '../src/configuration.js';
import type { Receipt } from '../src/receipt.js';
import { dockerBlockers, inspectSchemas } from '../upgrade/quiescence.js';
import type { ColdMetadataReader } from '../upgrade/quiescence.js';
import { readUpgradeReceipt, terminal } from '../upgrade/receipt.js';

/** Metadata and Journal blockers, cold under both leases; the reader needs this release's schema. */
function schemaBlockers(
  c: Captured,
  receipt: Receipt,
  authority: string,
  metadata?: ColdMetadataReader,
): readonly string[] {
  const schemas = inspectSchemas(c, receipt, authority, metadata);
  if (schemas.metadataSchema !== METADATA_SCHEMA_VERSION) throw new ProvisionError('upgrade_required');
  return schemas.blockers;
}
/**
 * The upgrade quiescence checks (`upgrade/quiescence.ts`): no unfinished upgrade, no live agent or
 * engine container, and no unfinished work in metadata or the Journal, including any unpublished
 * output slot and any deletion intent with pending files. Every blocker is named at once.
 */
export async function quiescent(
  c: Captured,
  receipt: Receipt,
  options: {
    authority: string;
    upgradeDirectory: string;
    inspect?: () => readonly string[];
    /** The bound metadata, when it is not the SQLite file (a metadata move from Postgres). */
    metadata?: ColdMetadataReader;
  },
): Promise<void> {
  const items: string[] = [];
  const upgrade = await readUpgradeReceipt(options.upgradeDirectory);
  if (receipt.upgradeFence !== undefined || !terminal(upgrade)) items.push('upgrade');
  // The daemon pin is not this operation's concern; live work and a live agent are.
  const live = await dockerBlockers(c, receipt.installationId, '');
  items.push(...live.filter((item) => item !== 'docker_daemon'));
  items.push(
    ...(options.inspect ? options.inspect() : schemaBlockers(c, receipt, options.authority, options.metadata)),
  );
  if (items.length) throw new MoveBlockedError(items);
}
/** One page of published artefacts from a read-only connection, opened per page under the leases. */
export function readPublishedPage(c: Captured, cursor: ArtefactCursor): ArtefactPage {
  const path = join(paths(c.request.root).backendData, 'metadata.sqlite');
  const db = new DatabaseSync(path, { readOnly: true, timeout: 100, defensive: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA cache_size=-2048; PRAGMA mmap_size=0;');
    return readColdPublishedArtefacts(db, cursor);
  } finally {
    db.close();
  }
}
