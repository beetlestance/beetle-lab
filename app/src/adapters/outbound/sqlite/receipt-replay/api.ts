import { validateApi, type ApiTypes } from '@beetle/contracts/api';
import { StorageError } from '../protocol.js';

/** A stored reply that is not its operation's documented shape is storage corruption. */
export function storedApi<N extends keyof ApiTypes>(name: N, input: unknown): ApiTypes[N] {
  const checked = validateApi(name, input);
  if (!checked.ok) throw new StorageError('unavailable');
  return checked.value;
}

export function storedRequire(condition: boolean): void {
  if (!condition) throw new StorageError('unavailable');
}
