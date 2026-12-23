import type { RunComparisonEnvironment } from '@beetle/contracts/api';

type Reach = RunComparisonEnvironment['targetReach'];

/** Names Docker and the loopback interface resolve on whichever machine asks. */
const MACHINE_NAMES =
  /(^|\.)(localhost|localhost\.localdomain|localhost6|localhost6\.localdomain6|docker\.internal|containers\.internal|local)$|^docker\.for\./u;
/** Loopback, unspecified, link-local and Docker's default bridge gateway. */
const MACHINE_ADDRESSES = /^(127\.|0\.|169\.254\.|172\.17\.0\.1$|\[::1?\]$|\[fe[89ab])/u;
/** Private ranges and suffixes: what answers depends on the network the machine is in. */
const PRIVATE_ADDRESSES =
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|\[f[cd])/u;
const PRIVATE_NAMES =
  /\.(internal|lan|home|home\.arpa|localdomain|localdomain6|intranet|private|corp|svc|cluster\.local)$/u;
const ADDRESS = /^(\d+\.){3}\d+$|^\[/u;

/** Loopback, unspecified and the names that only ever mean the host running the engine. */
const OWN_NAMES =
  /(^|\.)localhost$|^(localhost\.localdomain|localhost6|localhost6\.localdomain6)$|^(host|gateway)\.docker\.internal$|^docker\.for\.(mac|win)\.(localhost|host\.internal)$/u;
const OWN_ADDRESSES = /^(127\.|0\.0\.0\.0$|172\.17\.0\.1$|\[::1?\]$)/u;

/**
 * Decision 083: whether a target certainly is a service on the machine of whichever agent runs the test. Narrower than
 * `targetReach`: a `.local` name or a name without a dot can be one server that several machines reach.
 */
export function isOwnMachine(target: string): boolean {
  const host = hostOf(target);
  if (host === null) return false;
  return ADDRESS.test(host) ? OWN_ADDRESSES.test(mapped(host)) : OWN_NAMES.test(host);
}
function hostOf(target: string): string | null {
  try {
    return new URL(target).hostname.toLowerCase().replace(/\.$/u, '');
  } catch {
    return null;
  }
}

/**
 * Says whether a saved target can name another service on another machine. Read from the
 * address alone: nothing is resolved, so `other` is no promise that two machines reach one service.
 */
export function targetReach(target: string): Reach {
  const host = hostOf(target);
  if (host === null) return 'other';
  if (ADDRESS.test(host)) return addressReach(mapped(host));
  if (PRIVATE_NAMES.test(host)) return MACHINE_NAMES.test(host) ? dockerOrCluster(host) : 'private_network';
  // A name without a dot is a container or host name that each machine resolves for itself.
  return MACHINE_NAMES.test(host) || !host.includes('.') ? 'machine_local' : 'other';
}
/** `[::ffff:a.b.c.d]`, which a URL writes as two hex groups, is the IPv4 address it carries. */
function mapped(host: string): string {
  const groups = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/u.exec(host);
  if (!groups) return host;
  const bytes = (group: string) => [parseInt(group, 16) >> 8, parseInt(group, 16) & 255];
  return [...bytes(groups[1]!), ...bytes(groups[2]!)].join('.');
}
function addressReach(host: string): Reach {
  if (MACHINE_ADDRESSES.test(host)) return 'machine_local';
  return PRIVATE_ADDRESSES.test(host) ? 'private_network' : 'other';
}
/** `docker.internal` names are the machine's own; `cluster.local` is a cluster's. */
function dockerOrCluster(host: string): Reach {
  return host.endsWith('.cluster.local') ? 'private_network' : 'machine_local';
}
