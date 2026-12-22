import type { Server } from 'node:http';
import type { Scope } from '../admission/index.js';
import type { Catalog } from '../catalog/index.js';
import { withReport } from '../catalog/index.js';
import type { ListenerStore } from '../engine-report/index.js';
import { DEFAULT_CALLBACK_PORT } from '../engine-provider/settings.js';
import {
  EngineCredentials,
  EngineReportHub,
  closeServer,
  createEngineListener,
  listen,
  reportingGuard,
} from '../engine-report/index.js';
import type { OutputGuard } from '../guard/index.js';
import { engineProviderFactory, readsInputsFromStore } from '../engine-provider/index.js';
import { storedInputsFor } from './stored-inputs.js';
import type { AgentRuntimeOptions } from './types.js';

/** What the agent owns for reporting engines: the credentials, the hub, the private listener (decision 074). */
export class EngineCallback {
  readonly hub: EngineReportHub;
  private readonly credentials: EngineCredentials;
  private readonly port: number;
  private server?: Server;
  /** The installation ends a run whose uploaded bytes passed its output budget. */
  constructor(
    private readonly options: AgentRuntimeOptions,
    installation: () => { stop(key: Scope, reason: 'output_limit'): Promise<unknown> } | undefined,
  ) {
    this.credentials = new EngineCredentials(options.credential);
    this.hub = new EngineReportHub(this.credentials, (key) => {
      void installation()
        ?.stop(key, 'output_limit')
        .catch(() => undefined);
    });
    this.port = options.engineProvider?.callbackPort ?? DEFAULT_CALLBACK_PORT;
  }
  /** Engines are created by the provider, which reads each run's newest live frame from the hub. */
  provider(transport: AgentRuntimeOptions['transport']) {
    return engineProviderFactory({
      transport,
      ...(this.options.engineProvider ? { settings: this.options.engineProvider } : {}),
      readLive: (plan) => this.hub.readLive(plan.name),
    });
  }
  /** The catalog the whole agent uses, told where reporting engines find it and how a launch value is made. */
  catalog(catalog: Catalog): Catalog {
    return withReport(catalog, {
      url: `http://${this.options.engineProvider?.callbackHost ?? this.options.installation.agentContainer}:${this.port}`,
      launch: (name) => this.credentials.launch(name),
    });
  }
  guard(guard: OutputGuard): OutputGuard {
    return reportingGuard(guard, this.hub);
  }
  /** Installations with no reporting engine open no port. */
  async start(catalog: Catalog): Promise<void> {
    if (!catalog.engines.some((engine) => engine.profile.report)) return;
    this.server = createEngineListener(this.hub, this.store());
    await listen(this.server, this.port);
  }
  /** With an artefact store bound, the backend publishes inputs there and engines read them from it (decision 044). */
  private store(): ListenerStore | undefined {
    const inputs = storedInputsFor(this.options);
    if (!inputs) return undefined;
    const { engineProvider } = this.options;
    return { inputs, presign: !!engineProvider && readsInputsFromStore(engineProvider) };
  }
  close(): Promise<void> {
    return this.server ? closeServer(this.server) : Promise.resolve();
  }
}
