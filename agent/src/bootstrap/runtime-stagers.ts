import { Stager, type InputRequest, type VerifiedRoot } from '../staging/index.js';
import type { StoredInputs } from '../engine-report/index.js';
import type { Journal } from '../journal/index.js';
import type { ProducerGate } from '../producer-gate/index.js';
import type { AgentRuntimeOptions } from './types.js';
import { storedInputsFor } from './stored-inputs.js';

function storedVerifier(stored: StoredInputs) {
  return {
    verify: (request: InputRequest) =>
      stored.verify({
        organizationId: request.authority.organizationId,
        workspaceId: request.authority.workspaceId,
        id: request.input.id,
        sha256: request.input.sha256,
        bytes: request.input.bytes,
      }),
  };
}
/** One stager per installed engine, keyed by the catalogue entry the installation controller asks for. */
export function createStagers(
  stagers: Map<object, Stager>,
  options: AgentRuntimeOptions,
  root: VerifiedRoot,
  journal: Journal,
  gate: ProducerGate,
): void {
  const report = options.catalog.report;
  const stored = storedInputsFor(options);
  for (const engine of options.catalog.engines)
    stagers.set(
      engine,
      new Stager({
        root,
        journal,
        gate,
        profile: engine.profile,
        manifest: engine.manifest,
        validation: engine.validation,
        providers: options.providers,
        ...(engine.profile.report && report
          ? { report, ...(stored ? { storedInputs: storedVerifier(stored) } : {}) }
          : {}),
      }),
    );
}
