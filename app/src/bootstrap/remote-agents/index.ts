/** Decision 078: the backend's remote agents and, when configured, the link they dial. */
import { randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Server } from 'node:tls';
import { join } from 'node:path';
import { joinToken, publicKeyPin, tokenDigest } from '@beetle/contracts/agent-link';
import {
  createLinkServer,
  createWebLink,
  generatedCertificate,
  refuseUpgrade,
} from '../../adapters/inbound/agent-link/index.js';
import type { LinkAdmission, WebLink } from '../../adapters/inbound/agent-link/index.js';
import type { AgentRoute } from '../../adapters/outbound/runner/index.js';
import type { Metadata } from '../../adapters/outbound/sqlite/index.js';
import type { AgentRecord } from '../../ports/agents.js';
import type { AgentStatusView } from '../../ports/installation-status.js';
import type { InputService } from '../../ports/input-service.js';
import type { AgentConnectionConfiguration, RunnerInputSource } from '../../ports/runner.js';
import type { AgentLinkSettings } from './configuration.js';
import { runnerInputs } from './input-source.js';
import type { SecretVault } from '../../ports/secret-vault.js';
import { RemoteAgent } from './remote.js';

export interface RemoteAgentsOptions {
  readonly metadata: Metadata;
  readonly connection: AgentConnectionConfiguration;
  readonly dataRoot: string;
  readonly release?: string | undefined;
  readonly link?: AgentLinkSettings | undefined;
  /** The HTTP listener serves only the bundled proxy, which names each client (decision 035). */
  readonly behindProxy: boolean;
  /** What the bundled agent, and never a remote one, last reported about the backend's own images. */
  readonly bundled: () => AgentStatusView | null;
  /** Remote agents have no shared disk: a run's inputs are read here and sent to them. */
  readonly inputs: InputService | undefined;
  /** Decision 088: what is sent to an agent of a run's stored secrets. */
  readonly secrets: SecretVault;
}
const TOKEN_MS = 3_600_000;
const SEEN_MS = 30_000;

export class RemoteAgents {
  private readonly agents = new Map<string, { authority: string; remote: RemoteAgent }>();
  private readonly seen = new Map<string, number>();
  private readonly revoked = new Set<string>();
  private server: Server | undefined;
  private web: WebLink | undefined;
  private pin = '';
  private readonly inputs: RunnerInputSource;
  private constructor(private readonly options: RemoteAgentsOptions) {
    this.inputs = runnerInputs(options.inputs);
  }
  static async open(options: RemoteAgentsOptions): Promise<RemoteAgents> {
    const owner = new RemoteAgents(options);
    for (const authority of await options.metadata.agents.revokedAuthorities()) owner.revoked.add(authority);
    for (const record of await options.metadata.agents.list())
      if (record.journalAuthority && record.revokedAt === null) await owner.add(record.id, record.journalAuthority);
    return owner;
  }
  /** A revoked agent's journals stay known: its old runs must never be asked of another agent. */
  readonly route: AgentRoute = (authority) => {
    if (this.revoked.has(authority)) return 'revoked';
    for (const entry of this.agents.values()) if (entry.authority === authority) return entry.remote.gateway();
    return undefined;
  };
  private async add(id: string, authority: string): Promise<RemoteAgent> {
    let entry = this.agents.get(id);
    if (!entry) {
      const { connection, dataRoot, metadata } = this.options;
      const remote = await RemoteAgent.open({
        journalAuthority: authority,
        ...{ connection, dataRoot, metadata },
        inputs: this.inputs,
        secrets: this.options.secrets,
      });
      this.agents.set(id, (entry = { authority, remote }));
      if (this.revoked.has(authority)) await remote.close();
    }
    return entry.remote;
  }
  status(id: string): { online: boolean; view: AgentStatusView } | null {
    return this.agents.get(id)?.remote.status() ?? null;
  }
  async listen(): Promise<void> {
    const link = this.options.link;
    if (!link) return;
    const tls = link.tlsFiles
      ? { cert: await readFile(link.tlsFiles.cert, 'utf8'), key: await readFile(link.tlsFiles.key, 'utf8') }
      : await generatedCertificate(join(this.options.dataRoot, 'agent-link.key'));
    this.pin = publicKeyPin(new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' }) as Buffer);
    const { server, accept } = createLinkServer(tls, this.admission());
    if (link.port !== undefined) {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(link.port, link.host, resolve);
      });
      this.server = server;
    }
    if (link.web) this.web = createWebLink(accept, this.options.behindProxy);
  }
  servesWeb(): boolean {
    return this.options.link?.web === true;
  }
  /** An upgrade request on the public HTTP server; refused unless the link is served there and it is `/agent`. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (this.web) this.web.upgrade(request, socket, head);
    else refuseUpgrade(socket);
  }
  /** Why no agent can be added here, or null. */
  enrolmentRefusal(): 'link_disabled' | null {
    return this.options.link ? null : 'link_disabled';
  }
  /** The token is returned once and stored only as its digest. */
  async create(name: string, labels: readonly string[], ownerUserId: string | null) {
    const token = joinToken(this.options.connection.expectedInstallationId, this.pin, randomBytes(32));
    const now = new Date();
    const agent = await this.options.metadata.agents.create({
      id: randomUUID(),
      name,
      labels,
      ownerUserId,
      tokenDigest: tokenDigest(token),
      expiresAt: new Date(now.getTime() + TOKEN_MS).toISOString(),
      now: now.toISOString(),
    });
    const { url, agentHost } = this.options.link!;
    return agent ? { agent, token, backend: url, ...agentHost } : null;
  }
  async revoke(id: string): Promise<{ closedRuns: number } | null> {
    const closed = await this.options.metadata.agents.revoke(id, new Date().toISOString());
    if (!closed) return closed;
    // A pending agent was deleted and has no journal.
    const authority = (await this.options.metadata.agents.credential(id))?.journalAuthority;
    if (authority) this.revoked.add(authority);
    const entry = this.agents.get(id);
    this.agents.delete(id);
    await entry?.remote.close();
    return closed;
  }
  private admission(): LinkAdmission {
    const { metadata, connection, link } = this.options;
    return {
      agent: (id) => metadata.agents.credential(id),
      rotate: (id, publicKey) => metadata.agents.rotateKey(id, publicKey, new Date().toISOString()),
      pending: (digest) => metadata.agents.pending(digest, new Date().toISOString()),
      bundle: (agentId, name) =>
        Promise.resolve({
          agentId,
          ...(name ? { name } : {}),
          installationId: connection.expectedInstallationId,
          release: this.options.release ?? 'unknown',
          ...link!.catalogue,
          releaseDigests: this.options.bundled()?.lastFacts?.releaseDigests ?? {},
        }),
      enrol: async ({ digest, publicKey, journalAuthority, release }) => {
        const now = new Date().toISOString();
        const enrolled = await metadata.agents.enrol({
          tokenDigest: digest,
          publicKey,
          journalAuthority,
          release,
          now,
        });
        if (!enrolled) return null;
        await this.add(enrolled.id, journalAuthority);
        return enrolled.id;
      },
      tunnel: async (agent, facts, socket) => {
        const remote = await this.add(agent.id, agent.journalAuthority);
        this.touch(agent.id, facts.release);
        await remote.connected(facts, socket);
      },
    };
  }
  private touch(id: string, release: string): void {
    const now = Date.now();
    if (now - (this.seen.get(id) ?? 0) < SEEN_MS) return;
    this.seen.set(id, now);
    void this.options.metadata.agents.seen(id, release, new Date(now).toISOString()).catch(() => undefined);
  }
  records(): Promise<readonly AgentRecord[]> {
    return this.options.metadata.agents.list();
  }
  async close(): Promise<void> {
    this.web?.close();
    this.server?.close();
    await Promise.allSettled([...this.agents.values()].map((entry) => entry.remote.close()));
  }
}
export { agentLinkSettings } from './configuration.js';
export type { AgentLinkEnvironment, AgentLinkSettings } from './configuration.js';
