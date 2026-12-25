/**
 * The engine's own rules for a target and a request path (`engines/k6/compiler/suite/target.ts`), applied to values
 * filled into them so that a mistake is named before a run is queued. The engine checks again.
 */
export function hasControl(value: string, maximum = 31): boolean {
  return [...value].some((char) => char.charCodeAt(0) <= maximum || char.charCodeAt(0) === 127);
}
function parsed(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}
/** An http or https base address without credentials, query or fragment. */
export function validAddress(value: string): boolean {
  if (value.length > 4096 || /[\s\\?#]/.test(value) || hasControl(value)) return false;
  const url = parsed(value);
  return url !== null && ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password;
}
const badPathCharacters = (value: string) => /[\\?#]/.test(value) || hasControl(value, 32);
export function safeRelativePath(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//') || badPathCharacters(value)) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return false;
  }
  return (
    !badPathCharacters(decoded) &&
    !decoded.startsWith('//') &&
    !decoded.split('/').some((segment) => segment === '.' || segment === '..')
  );
}
/** Scheme, host and port as written, or null for anything that is not an http or https address. */
export function originOf(value: string): string | null {
  const url = parsed(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || !url.hostname) return null;
  url.hostname = url.hostname.replace(/\.+$/, '');
  return url.origin.toLowerCase();
}
const IPV4 = /^([0-9]{1,3}\.){3}[0-9]{1,3}$/;
const DOTTED_NAME = /^([\p{L}\p{N}_-]+\.)+(\p{L}+|xn--[a-z0-9-]+)$/iu;
// Only a bracketed IPv6 address takes a port: a bare one has colons of its own.
const HOST_PORT = /^(\[[^\]\s/?#@\\]+\]|[^\s/?#@\\:[\]]+):([0-9]{1,5})$/;
/** The host as an address would hold it: lower case, without trailing dots. */
function hostName(host: string): string | null {
  const name = parsed(`http://${host}`)?.hostname.replace(/\.+$/, '');
  return name ? name.toLowerCase() : null;
}
/**
 * What one value of a prod environment protects, or null when it names no address. A URL protects its scheme, host and
 * port; `host:port` that host and port; a bare IPv4 address or a dotted name ending in letters that host on any port.
 */
export function protectedAddress(value: string): string | null {
  const origin = originOf(value);
  if (origin) return origin;
  const pair = HOST_PORT.exec(value);
  if (pair) {
    const host = hostName(pair[1]!);
    return host && Number(pair[2]) <= 65535 ? `port:${host}:${Number(pair[2])}` : null;
  }
  const bare = value.replace(/\.+$/, '');
  if (!IPV4.test(bare) && !DOTTED_NAME.test(bare)) return null;
  const host = hostName(bare);
  return host && `host:${host}`;
}
/** Every form under which a target's origin may be protected. */
export function addressKeys(origin: string): string[] {
  const url = new URL(origin);
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return [origin, `port:${url.hostname}:${port}`, `host:${url.hostname}`];
}
/** The host alone of what `protectedAddress` or `originOf` gave. */
export function hostOfAddress(address: string): string {
  if (address.startsWith('host:')) return address.slice(5);
  if (address.startsWith('port:')) return address.slice(5, address.lastIndexOf(':'));
  return new URL(address).hostname;
}
/** The address names something only the agent's own machine or its network can reach. */
export function machineAddress(value: string): boolean {
  const host = parsed(value)?.hostname.replace(/^\[|\]$/g, '') ?? '';
  if (!host) return false;
  return host === 'host.docker.internal' || host === '::1' || /^127\./.test(host) || !/[.:]/.test(host);
}
