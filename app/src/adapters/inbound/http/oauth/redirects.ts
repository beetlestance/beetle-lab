/**
 * Decision 082: a client may only be sent back to the person's own machine. That is what an MCP client on a desktop
 * needs, and it leaves no address another site could collect a code at.
 */
const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);
/** RFC 8252 section 7.3: the port of a loopback IP literal is the client's to choose at each sign-in. */
const ANY_PORT = new Set(['127.0.0.1', '[::1]']);

function loopbackRedirect(value: string): URL | undefined {
  if (value.length > 512 || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  const plain = url.protocol === 'http:' && !url.username && !url.password && !url.hash && url.href === value;
  return plain && LOOPBACK.has(url.hostname) ? url : undefined;
}
export const acceptableRedirect = (value: string): boolean => loopbackRedirect(value) !== undefined;

/** The requested address if it is a registered one, compared exactly but for a loopback IP literal's port. */
export function matchRedirect(registered: readonly string[], requested: string): string | undefined {
  if (registered.includes(requested)) return requested;
  const asked = loopbackRedirect(requested);
  if (!asked || !ANY_PORT.has(asked.hostname)) return undefined;
  const found = registered.some((entry) => {
    const known = loopbackRedirect(entry);
    return known?.hostname === asked.hostname && known.pathname === asked.pathname && known.search === asked.search;
  });
  return found ? requested : undefined;
}
