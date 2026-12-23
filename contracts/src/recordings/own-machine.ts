/** Loopback, unspecified and the names that only ever mean the host running the engine. */
const OWN_NAMES =
  /(^|\.)localhost$|^(localhost\.localdomain|localhost6|localhost6\.localdomain6)$|^(host|gateway)\.docker\.internal$|^docker\.for\.(mac|win)\.(localhost|host\.internal)$/u;
const OWN_ADDRESSES = /^(127\.|0\.0\.0\.0$|172\.17\.0\.1$|\[::1?\]$)/u;
export const IP_ADDRESS = /^(\d+\.){3}\d+$|^\[/u;

export function targetHost(target: string): string | null {
  try {
    return new URL(target).hostname.toLowerCase().replace(/\.$/u, '');
  } catch {
    return null;
  }
}

/** `[::ffff:a.b.c.d]`, which a URL writes as two hex groups, is the IPv4 address it carries. */
export function mappedAddress(host: string): string {
  const groups = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/u.exec(host);
  if (!groups) return host;
  const bytes = (group: string) => [parseInt(group, 16) >> 8, parseInt(group, 16) & 255];
  return [...bytes(groups[1]!), ...bytes(groups[2]!)].join('.');
}

/**
 * Decision 083: whether a target certainly is a service on the machine of whichever agent runs the
 * test. A `.local` name or a name without a dot can be one server that several machines reach.
 * Decision 084: only such a target gives a heap snapshot.
 */
export function isOwnMachine(target: string): boolean {
  const host = targetHost(target);
  if (host === null) return false;
  return IP_ADDRESS.test(host) ? OWN_ADDRESSES.test(mappedAddress(host)) : OWN_NAMES.test(host);
}
