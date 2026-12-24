/** One enrolled remote agent in the backend: its tunnel, its gateway and its own capacity loop. */
import type { Capabilities, ClientResult } from '@beetle/contracts';
import { AgentTunnel } from '../../adapters/inbound/agent-link/index.js';
import type { TunnelFacts } from '../../adapters/inbound/agent-link/index.js';
import { openCapacitySource } from '../../adapters/outbound/capacity/index.js';
import { createRunnerGateway } from '../../adapters/outbound/runner/index.js';
import type { AgentGateway } from '../../adapters/outbound/runner/index.js';
import type { Metadata } from '../../adapters/outbound/sqlite/index.js';
import { AgentStatusBoard } from '../../application/installation-status/index.js';
import type { AgentStatusView } from '../../ports/installation-status.js';
import type { AgentConnectionConfiguration, RunnerInputSource } from '../../ports/runner.js';
import { startRuntimePoller } from '../runtime-poller.js';
import type { RuntimePoller } from '../runtime-poller.js';
import { createRuntimePublisher } from '../runtime-publication.js';
import type { SecretVault } from '../../ports/secret-vault.js';

export interface RemoteOptions {
  readonly journalAuthority: string;
  readonly dataRoot: string;
  readonly connection: AgentConnectionConfiguration;
  readonly metadata: Metadata;
  readonly inputs: RunnerInputSource;
  readonly secrets: SecretVault;
}
/** No credential yet: the agent has not connected since this backend started, so nothing is sent. */
const UNSEEN = 'x'.repeat(43);
/** A measured clock offset is kept until it moves by more than this, so sample times stay ordered. */
const CLOCK_DRIFT_MS = 100;
const RESTART_MS = 2000;

/** The agent's capacity timestamps in backend time, erring early by the measurement error. */
export function rebase(reply: ClientResult<Capabilities>, clock: TunnelFacts['clock']): ClientResult<Capabilities> {
  if (!reply.ok) return reply;
  const shift = clock.offsetMs + clock.errorMs;
  const moved = (at: number) => at - shift;
  const observation = reply.value.observation;
  return {
    ok: true,
    value: {
      ...reply.value,
      observation: {
        ...observation,
        sampleStartedAtMs: moved(observation.sampleStartedAtMs),
        observedAtMs: moved(observation.observedAtMs),
        expiresAtMs: moved(observation.expiresAtMs),
        guards: { ...observation.guards, observedAtMs: moved(observation.guards.observedAtMs) },
      },
    },
  };
}

export class RemoteAgent {
  private credential = UNSEEN;
  private clock: TunnelFacts['clock'] = { offsetMs: 0, errorMs: 0 };
  private board: AgentStatusBoard;
  private current!: AgentGateway;
  private poller: RuntimePoller | undefined;
  private restart: NodeJS.Timeout | undefined;
  private work: Promise<unknown> = Promise.resolve();
  private closed = false;
  private constructor(
    readonly tunnel: AgentTunnel,
    private readonly options: RemoteOptions,
  ) {
    this.board = this.newBoard();
    this.current = this.newGateway();
  }
  static async open(options: RemoteOptions): Promise<RemoteAgent> {
    const agent = new RemoteAgent(await AgentTunnel.open(), options);
    await agent.serial(() => agent.startPoller());
    return agent;
  }
  gateway(): AgentGateway {
    return this.current;
  }
  status(): { online: boolean; view: AgentStatusView } {
    return { online: this.tunnel.online(), view: this.board.snapshot() };
  }
  /** A fresh authenticated connection: adopt what it says about the agent, then park it. */
  async connected(facts: TunnelFacts, socket: Parameters<AgentTunnel['park']>[0]): Promise<void> {
    if (Math.abs(facts.clock.offsetMs - this.clock.offsetMs) > CLOCK_DRIFT_MS) this.clock = facts.clock;
    else this.clock = { offsetMs: this.clock.offsetMs, errorMs: facts.clock.errorMs };
    if (facts.credential !== this.credential) {
      this.credential = facts.credential;
      await this.serial(async () => {
        await this.stop();
        this.current = this.newGateway();
        await this.startPoller();
      });
    }
    this.tunnel.park(socket);
  }
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.work.then(task);
    this.work = next.catch(() => undefined);
    return next;
  }
  private newBoard(): AgentStatusBoard {
    return new AgentStatusBoard(
      this.options.connection.profiles.map(({ engine }) => ({
        profileId: engine.profileId,
        imageDigest: engine.imageDigest,
        id: engine.id,
        configVersion: engine.configVersion,
      })),
    );
  }
  private configuration(): AgentConnectionConfiguration {
    return { ...this.options.connection, origin: this.tunnel.origin() };
  }
  private newGateway(): AgentGateway {
    return createRunnerGateway(
      { configuration: this.configuration(), token: this.credential },
      this.options.inputs,
      this.options.secrets,
    );
  }
  private async startPoller(): Promise<void> {
    if (this.closed) return;
    const { dataRoot, metadata, journalAuthority } = this.options;
    const gateway = this.current;
    const source = await openCapacitySource({
      dataRoot,
      configuration: this.configuration(),
      status: this.board,
      gateway: {
        capabilities: async (signal) => rebase(await gateway.capabilities(signal), this.clock),
        attempt: (identity) => gateway.attempt(identity),
        close: () => Promise.resolve(),
      },
    });
    const publish = createRuntimePublisher({
      updateRuntime: (observation) => metadata.updateRuntime(observation, journalAuthority),
    });
    this.poller = startRuntimePoller({
      // Only the journal this agent enrolled with counts: a replaced one gets no runs.
      source: {
        sample: async (signal) => {
          const observation = await source.sample(signal);
          return observation?.journalAuthority === journalAuthority ? observation : null;
        },
        close: () => source.close(),
      },
      publish,
      onFailure: () => {
        this.restart = setTimeout(() => void this.serial(() => this.replacePoller()), RESTART_MS);
        return undefined;
      },
    });
  }
  private async replacePoller(): Promise<void> {
    await this.poller?.close().catch(() => undefined);
    await this.startPoller();
  }
  private async stop(): Promise<void> {
    clearTimeout(this.restart);
    await this.poller?.close().catch(() => undefined);
    this.poller = undefined;
    await this.current.close();
  }
  /** Ends every connection and withdraws the agent's capacity; its gateway then only fails. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.tunnel.close();
    await this.serial(() => this.stop());
    await this.options.metadata.updateRuntime(null, this.options.journalAuthority).catch(() => undefined);
  }
}
