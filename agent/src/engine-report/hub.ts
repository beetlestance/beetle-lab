import { MAILBOX_BYTES, MAILBOX_FOOTER_OFFSET, MAILBOX_HEADER_BYTES } from '@beetle/contracts/live-mailbox';
import { ENGINE_LINK_MAX_LIVE_BYTES, ENGINE_LINK_RENEW_MS } from '@beetle/contracts/engine-link';
import type { EngineLinkCompletion } from '@beetle/contracts/engine-link';
import type { Scope } from '../admission/index.js';
import type { LiveReadReply } from '../engine-provider/types.js';
import type { RuntimePlan } from '../backends/docker/index.js';
import type { EngineCredentials, TokenFacts } from './credentials.js';
import { Session } from './session.js';

/** Tokens issued just before a renewal keep working for this long, so a request already in flight is not cut. */
const OVERLAP_MS = 2 * ENGINE_LINK_RENEW_MS;
export type AuthResult =
  { readonly ok: true; readonly session: Session; readonly facts: TokenFacts } | { readonly ok: false };
export interface AttachRequest {
  readonly key: Scope;
  readonly plan: RuntimePlan;
  readonly outputBytes: number;
}
/**
 * The agent's side of every reporting engine: one session per running plan, found by runtime name.
 * A session exists while the output guard watches its attempt, so a callback for an attempt the agent
 * does not own never finds one (decision 074).
 */
export class EngineReportHub {
  private readonly sessions = new Map<string, Session>();
  constructor(
    readonly credentials: EngineCredentials,
    private readonly stop: (key: Scope) => void,
    private readonly now: () => number = Date.now,
  ) {}
  attach(request: AttachRequest): void {
    const { plan, key, outputBytes } = request;
    if (!plan.reporting || this.sessions.has(plan.name)) return;
    this.sessions.set(plan.name, new Session(plan.name, plan.directories, outputBytes, () => this.stop(key)));
  }
  detach(name: string): void {
    this.sessions.delete(name);
  }
  session(name: string): Session | undefined {
    return this.sessions.get(name);
  }
  /** A bearer token is current, or one epoch behind within the overlap, never older and never expired. */
  authenticate(token: string): AuthResult {
    const facts = this.credentials.open(token);
    const session = facts && this.sessions.get(facts.name);
    if (!facts || !session) return { ok: false };
    const now = this.now();
    if (facts.expiresAt <= now) return { ok: false };
    const current = session.epoch === 0 || facts.epoch === session.epoch;
    const previous = facts.epoch === session.epoch - 1 && now < session.rotatedAt + OVERLAP_MS;
    if (!current && !previous) return { ok: false };
    if (session.epoch === 0) session.epoch = facts.epoch;
    session.lastContact = now;
    return { ok: true, session, facts };
  }
  /** The one registration an engine may make: it trades its launch credential for the first token. */
  register(name: string, presented: string): { session: Session; token: string; expiresAt: number } | undefined {
    const session = this.sessions.get(name);
    if (!session || session.registered || !this.credentials.validLaunch(name, presented)) return undefined;
    session.registered = true;
    return { session, ...this.rotate(session) };
  }
  rotate(session: Session): { token: string; expiresAt: number } {
    session.epoch += 1;
    session.rotatedAt = this.now();
    session.lastContact = session.rotatedAt;
    return this.credentials.issue(session.name, session.epoch, session.rotatedAt);
  }
  /** A pushed frame in the mailbox's fixed envelope, rebuilt so the reader verifies it as it always has. */
  storeFrame(session: Session, body: Uint8Array): boolean {
    if (body.length <= MAILBOX_HEADER_BYTES || body.length > ENGINE_LINK_MAX_LIVE_BYTES) return false;
    const image = new Uint8Array(MAILBOX_BYTES);
    image.set(body.subarray(0, MAILBOX_HEADER_BYTES), 0);
    image.set(body.subarray(MAILBOX_HEADER_BYTES), MAILBOX_HEADER_BYTES);
    image.set(body.subarray(0, MAILBOX_HEADER_BYTES), MAILBOX_FOOTER_OFFSET);
    session.frame = image;
    return true;
  }
  readLive(name: string): LiveReadReply {
    const session = this.sessions.get(name);
    const ended = session?.loadEnded ? ({ loadEnded: true } as const) : {};
    const frame = session?.frame;
    return frame ? { ok: true, status: 200, image: frame, ...ended } : { ok: true, status: 404, image: null, ...ended };
  }
  /** The upload set is whole: in order, each as sent, ending with the sealed result. */
  complete(session: Session, value: EngineLinkCompletion): boolean {
    const sent = session.uploads;
    if (
      session.completion ||
      session.uploading ||
      !Number.isSafeInteger(value.exitCode) ||
      value.files.length !== sent.length
    )
      return false;
    if (!sent.every((file, index) => same(file, value.files[index]))) return false;
    session.completion = { exitCode: value.exitCode };
    return true;
  }
}
const same = (a: { path: string; size: number; sha256: string }, b?: { path: string; size: number; sha256: string }) =>
  !!b && a.path === b.path && a.size === b.size && a.sha256 === b.sha256;
