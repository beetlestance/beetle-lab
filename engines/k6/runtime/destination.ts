import type { CompiledSuite, DeepReadonly } from '../plan/index.js';
import { stop } from './failure.js';
import type { HttpRequest } from './types.js';

/** k6 has no URL parser. The target was normalized when it was compiled; anything unexpected does not match. */
const ADDRESS = /^(https?):\/\/(\[[0-9a-f:.]+\]|[^/?#:@[\]\\\s]+)(?::([0-9]{1,5}))?(?=[/?#]|$)/i;
const DEFAULT_PORTS: Record<string, number> = { http: 80, https: 443 };

/** `scheme://host[:port]` as the backend writes a destination, or null. */
export function originOfAddress(url: string): string | null {
  const found = ADDRESS.exec(url);
  if (!found) return null;
  const scheme = found[1]!.toLowerCase();
  const host = found[2]!.toLowerCase().replace(/\.+$/, '');
  const port = found[3] === undefined ? DEFAULT_PORTS[scheme]! : Number(found[3]);
  if (!host || port > 65535) return null;
  return `${scheme}://${host}${port === DEFAULT_PORTS[scheme] ? '' : `:${port}`}`;
}
/**
 * Decision 088: the last check, on the request as it leaves. A secret Lab stores carries the one address it may be
 * sent to; a request that used one and goes elsewhere, or names another Host, is not sent.
 */
export function destinationGuard(suite: DeepReadonly<CompiledSuite>) {
  const allowed = new Map(
    suite.identity.secrets
      .filter((secret) => secret.provider === 'lab')
      .map((secret) => [secret.name, secret.version?.slice(secret.version.indexOf('@') + 1) ?? '']),
  );
  return (request: HttpRequest, used: ReadonlySet<string>): void => {
    const restricted = [...used].filter((name) => allowed.has(name));
    if (!restricted.length) return;
    const origin = originOfAddress(request.url);
    if (restricted.some((name) => allowed.get(name) !== origin)) stop('secret');
    if (Object.keys(request.headers).some((header) => header.toLowerCase() === 'host')) stop('secret');
  };
}
