import type { Server } from 'node:http';
import type { OutputGuard, OutputWatchRequest } from '../guard/index.js';
import type { EngineReportHub } from './hub.js';
export { EngineCredentials } from './credentials.js';
export { EngineReportHub } from './hub.js';
export { createEngineListener } from './listener.js';
export type { ListenerStore } from './listener.js';
export { StoredInputs, objectStoreFromEnvironment } from './object-inputs.js';
export type { ObjectStoreSettings, StoredInput } from './object-inputs.js';

/**
 * The output guard, with every watch also registering its attempt with the report hub, so a reporting
 * engine's callback finds a session exactly while the agent watches that attempt's output.
 */
export function reportingGuard(guard: OutputGuard, hub: EngineReportHub): OutputGuard {
  return {
    start: () => guard.start(),
    status: () => guard.status(),
    close: () => guard.close(),
    watch(request: OutputWatchRequest) {
      const watch = guard.watch(request);
      hub.attach({ key: request.key, plan: request.plan, outputBytes: request.outputBytes });
      return {
        initial: watch.initial,
        status: () => watch.status(),
        close: () => {
          hub.detach(request.plan.name);
          return watch.close();
        },
      };
    },
  };
}
export function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      server.off('error', reject);
      resolve();
    });
  });
}
export function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}
