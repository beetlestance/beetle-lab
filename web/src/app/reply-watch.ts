import type { ApiClient, ApiClientResult } from '@beetle/contracts/api';

/**
 * A copy of the client whose every method reports its reply to `observe` (operation name and
 * reply) before returning it unchanged. The client is frozen, so a Proxy may not substitute its
 * methods; a copy with wrapped methods may. The upgrade and storage stall watches use it.
 */
export function watchReplies(api: ApiClient, observe: (name: string, reply: ApiClientResult<unknown>) => void) {
  const watch =
    (name: string, method: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      const result = method.apply(api, args);
      if (!(result instanceof Promise)) return result;
      return result.then((reply: unknown) => {
        if (reply && typeof reply === 'object' && 'ok' in reply) observe(name, reply as ApiClientResult<unknown>);
        return reply;
      });
    };
  const entries = Object.entries(api).map(([key, value]) => [
    key,
    typeof value === 'function' ? watch(key, value as (...args: unknown[]) => unknown) : value,
  ]);
  return Object.freeze(Object.fromEntries(entries)) as ApiClient;
}
