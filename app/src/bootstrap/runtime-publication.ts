import { StorageError } from '../adapters/outbound/sqlite/index.js';
import type { Metadata } from '../adapters/outbound/sqlite/index.js';
import type { RuntimePublisher } from './runtime-poller.js';

/**
 * Expiry/order refusal is explicit; storage ownership/unknown outcome errors propagate.
 * A full metadata mailbox refuses before the worker sees the operation, so nothing was
 * published: that is `busy`, and the poller tries again on its next tick. The stored
 * observation expires by itself within a second, so a skipped tick never extends it.
 */
export function createRuntimePublisher(metadata: Pick<Metadata, 'updateRuntime'>): RuntimePublisher {
  const update = metadata.updateRuntime.bind(metadata);
  return async (observation) => {
    try {
      if ((await update(observation)) !== null) throw new Error('Invalid runtime publication acknowledgement');
      return true;
    } catch (error) {
      if (error instanceof StorageError && error.code === 'queue_full') return 'busy';
      if (
        observation !== null &&
        error instanceof StorageError &&
        (error.code === 'invalid_input' || error.code === 'invalid_value')
      )
        return false;
      throw error;
    }
  };
}
