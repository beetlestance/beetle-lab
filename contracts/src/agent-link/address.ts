/**
 * The two forms of the address an agent dials (decisions 078 and 102): `host:port`, the agent listener itself, or
 * `http(s)://host[:port]/agent`, a WebSocket on the backend's web address with the same TLS link inside it.
 */
export const LINK_WEB_PATH = '/agent';
/** The largest WebSocket message either end takes; the link writes TLS records, which are far smaller. */
export const LINK_WEB_MESSAGE_BYTES = 262_144;

export type LinkAddress =
  | { readonly kind: 'tcp'; readonly host: string; readonly port: number }
  | { readonly kind: 'web'; readonly url: string };

const WEB = /^https?:\/\/(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]{1,253})(:[1-9][0-9]{0,4})?\/agent$/;

function tcp(address: string): LinkAddress | null {
  const at = address.lastIndexOf(':');
  const host = address.slice(0, at).replace(/^\[|\]$/g, '');
  const port = Number(address.slice(at + 1));
  if (at < 1 || !host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { kind: 'tcp', host, port };
}
/** Null when it is neither form. */
export function linkAddress(address: string): LinkAddress | null {
  if (!address.includes('://')) return tcp(address);
  if (!WEB.test(address) || !URL.canParse(address)) return null;
  return { kind: 'web', url: address.replace(/^http/, 'ws') };
}
