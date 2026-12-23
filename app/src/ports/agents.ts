import type { RunHostRecord } from '@beetle/contracts/api';
import type { AgentStatusView } from './installation-status.js';

/** Decision 078: the agents of this installation and the label a workspace or suite requires. */
export interface AgentRecord {
  readonly id: string;
  readonly kind: 'bundled' | 'remote';
  readonly name: string;
  readonly labels: readonly string[];
  readonly draining: boolean;
  /** Set once the agent redeemed its join token. */
  readonly journalAuthority: string | null;
  readonly release: string | null;
  readonly createdAt: string;
  readonly lastSeenAt: string | null;
  readonly revokedAt: string | null;
  readonly tokenExpiresAt: string | null;
  /** Runs charged to this agent that have not ended. */
  readonly activeRuns: number;
  /** Decision 083: null for a shared agent. */
  readonly ownerUserId: string | null;
  readonly ownerName: string | null;
}
export interface AgentCredential {
  readonly id: string;
  readonly publicKey: string;
  readonly journalAuthority: string;
  readonly revoked: boolean;
}
export interface RunAgent {
  readonly id: string;
  readonly name: string;
  readonly kind: 'bundled' | 'remote';
}
export interface RunOfWorkspace {
  readonly runId: string;
  readonly organizationId: string;
  readonly workspaceId: string;
}
export interface AgentEnrolment {
  readonly tokenDigest: string;
  readonly publicKey: string;
  readonly journalAuthority: string;
  readonly release: string;
  readonly now: string;
}
/** A pending agent, its one-time token and what the agent host's `.env` has to say. */
export interface AgentInvitation {
  readonly agent: AgentRecord;
  readonly token: string;
  readonly backend: string;
  /** `BEETLE_HOME` and `BEETLE_INSTANCE` as this installation has them. */
  readonly home: string;
  readonly instance: string;
}
/** What the Agents screen needs from the running backend, over the store's records. */
export interface AgentDirectory {
  records(): Promise<readonly AgentRecord[]>;
  /** A remote agent's live connection and last capacity sample. */
  status(id: string): { online: boolean; view: AgentStatusView } | null;
  enrolmentRefusal(): 'link_disabled' | null;
  create(name: string, labels: readonly string[], ownerUserId: string | null): Promise<AgentInvitation | null>;
  revoke(id: string): Promise<{ closedRuns: number } | null>;
}
export interface AgentStore {
  /** Every agent still there, then the most recently revoked. */
  list(): Promise<readonly AgentRecord[]>;
  get(id: string): Promise<AgentRecord | null>;
  revokedAuthorities(): Promise<readonly string[]>;
  create(input: {
    id: string;
    name: string;
    labels: readonly string[];
    ownerUserId: string | null;
    tokenDigest: string;
    expiresAt: string;
    now: string;
  }): Promise<AgentRecord | null>;
  /** The pending agent a live join token names, without spending it. */
  pending(tokenDigest: string, now: string): Promise<{ id: string; name: string } | null>;
  /** Spends the token once. Null: unknown, expired, used, or a journal already known. */
  enrol(input: AgentEnrolment): Promise<{ id: string } | null>;
  credential(id: string): Promise<AgentCredential | null>;
  rotateKey(id: string, publicKey: string, now: string): Promise<boolean>;
  seen(id: string, release: string, now: string): Promise<null>;
  update(
    id: string,
    change: { name?: string; labels?: readonly string[]; draining?: boolean; ownerUserId?: string | null },
  ): Promise<AgentRecord | null>;
  /** Ends the agent for good and closes its unfinished runs as `runtime_lost`; a pending one is deleted. */
  revoke(id: string, now: string): Promise<{ closedRuns: number } | null>;
  requirement(scopeId: string): Promise<string | null>;
  /** Decision 083: whether runs in the workspace may go to personal agents. */
  personalAllowed(workspaceId: string): Promise<boolean>;
  putPersonalAllowed(workspaceId: string, allowed: boolean): Promise<null>;
  putRequirement(input: {
    scopeKind: 'workspace' | 'suite';
    scopeId: string;
    organizationId: string;
    workspaceId: string;
    label: string | null;
  }): Promise<null>;
  /** Where the run's active attempt was dispatched: as recorded then, else by its journal's agent now. */
  runAgent(input: RunOfWorkspace): Promise<RunAgent | null>;
  /** What was recorded at dispatch; null for a run dispatched before that was recorded, or never. */
  runHost(input: RunOfWorkspace): Promise<RunHostRecord | null>;
}
