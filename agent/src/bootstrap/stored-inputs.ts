import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { StoredInputs } from '../engine-report/index.js';
import type { AgentRuntimeOptions } from './types.js';

const shared = new WeakMap<AgentRuntimeOptions, StoredInputs>();
/** The reader of the bound artefact store's inputs, one per runtime; undefined for a local installation. */
export function storedInputsFor(options: AgentRuntimeOptions): StoredInputs | undefined {
  if (!options.objectStore) return undefined;
  let inputs = shared.get(options);
  if (!inputs) {
    const chain = defaultProvider();
    inputs = new StoredInputs(options.objectStore, () => chain());
    shared.set(options, inputs);
  }
  return inputs;
}
