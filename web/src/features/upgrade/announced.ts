import type { UpgradeStatus } from '@beetle/contracts/api';

/**
 * An upgrade this tab saw announced, kept in sessionStorage so a reload while the backend
 * is stopped for it says "offline for the upgrade" rather than "not answering". It records
 * what a serving backend last reported (operation and phase; both null after a bare
 * `upgrade_pending` refusal) and when Beetle stopped answering. It never says how the
 * upgrade went: only a status read from a serving backend may.
 */
export interface Announcement {
  readonly operationId: string | null;
  readonly phase: 'draining' | 'fenced' | 'activated' | null;
  readonly offlineSince: number | null;
}

const KEY = 'beetle.upgrade.announced';
const MAX_LENGTH = 256;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const phases = new Set(['draining', 'fenced', 'activated']);

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

const validOperation = (value: unknown) => value === null || (typeof value === 'string' && UUID.test(value));
const validPhase = (value: unknown) => value === null || (typeof value === 'string' && phases.has(value));
const validSince = (value: unknown) => value === null || (Number.isSafeInteger(value) && (value as number) >= 0);

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Strict: anything else in the slot reads as no announcement. */
export function parseAnnouncement(raw: string | null): Announcement | null {
  if (!raw || raw.length > MAX_LENGTH) return null;
  const value = parseJson(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { operationId, phase, offlineSince, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return null;
  if (!validOperation(operationId) || !validPhase(phase) || !validSince(offlineSince)) return null;
  return { operationId, phase, offlineSince } as Announcement;
}

export function readAnnouncement(): Announcement | null {
  try {
    return parseAnnouncement(storage()?.getItem(KEY) ?? null);
  } catch {
    return null;
  }
}

/** Writes or clears the slot; a browser that refuses storage keeps only the tab's memory. */
export function storeAnnouncement(announcement: Announcement | null): void {
  try {
    const slot = storage();
    if (!announcement) slot?.removeItem(KEY);
    else slot?.setItem(KEY, JSON.stringify(announcement));
  } catch {
    /* Storage full or refused: the announcement lasts as long as this page. */
  }
}

/**
 * The announcement after a serving backend reported `status`. Draining and fenced announce
 * (or update) it. Open or activated clears it only for a different operation or none; the
 * same operation activated stays announced, since setup restarts the services to record it.
 */
export function afterStatus(stored: Announcement | null, status: UpgradeStatus): Announcement | null {
  if (status.phase === 'draining' || status.phase === 'fenced')
    return { operationId: status.operationId, phase: status.phase, offlineSince: null };
  if (stored && status.operationId !== null && status.operationId === stored.operationId)
    return {
      operationId: stored.operationId,
      phase: status.phase === 'activated' ? 'activated' : stored.phase,
      offlineSince: null,
    };
  return null;
}
