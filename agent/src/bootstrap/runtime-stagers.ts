import { addAbortSignal } from 'node:stream';
import { Stager, type InputRequest, type Providers, type VerifiedRoot } from '../staging/index.js';
import type { StoredInputs } from '../engine-report/index.js';
import type { Journal } from '../journal/index.js';
import type { ProducerGate } from '../producer-gate/index.js';
import type { AgentRuntimeOptions } from './types.js';
import { storedInputsFor } from './stored-inputs.js';

const storedInput = ({ authority, input }: InputRequest) => ({
  organizationId: authority.organizationId,
  workspaceId: authority.workspaceId,
  id: input.id,
  sha256: input.sha256,
  bytes: input.bytes,
});
/** An export engine has no network, so its inputs are copied from the store into its folder; staging checks the bytes. */
function copiedInputs(providers: Providers, stored: StoredInputs): Providers {
  return {
    input: async (request) => addAbortSignal(request.signal, await stored.open(storedInput(request))),
    secret: (request) => providers.secret(request),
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
  for (const engine of options.catalog.engines) {
    const reports = engine.profile.report && report;
    stagers.set(
      engine,
      new Stager({
        root,
        journal,
        gate,
        profile: engine.profile,
        manifest: engine.manifest,
        validation: engine.validation,
        providers: stored && !reports ? copiedInputs(options.providers, stored) : options.providers,
        ...(reports
          ? {
              report,
              ...(stored
                ? { storedInputs: { verify: (request: InputRequest) => stored.verify(storedInput(request)) } }
                : {}),
            }
          : {}),
      }),
    );
  }
}
