import { bounded, boundedText, isRelease, store } from './model.js';

/**
 * Decision 071: the oldest release a newer release upgrades from (its root `package.json`
 * `beetle.upgradesFrom`, decision 043), read from GitHub's contents API on the same host as the
 * release check, with the same privacy: only `Accept`, no credentials or referrer, 10 s and 512 KiB.
 * Asked only when the administrator prepares an upgrade to a known newer release; a success is
 * cached per version (`beetle.updates.floor`), a failure is not.
 */
export const releaseFloorUrl = (version: string) =>
  `https://api.github.com/repos/beetlestance/beetle-lab/contents/package.json?ref=v${version}`;
const key = 'beetle.updates.floor';

export interface TargetFloor {
  readonly version: string;
  readonly floor: string;
}
/** The recorded floor of `version`, or null when none was read for it. */
export function cachedFloor(version: string): string | null {
  try {
    const value = JSON.parse(store.get(key) ?? 'null') as Partial<TargetFloor> | null;
    if (!value || value.version !== version || !isRelease(value.floor)) return null;
    return value.floor!;
  } catch {
    return null;
  }
}

/** `beetle.upgradesFrom` of a release's `package.json`, or null when it declares none. */
function floorOf(text: string | null): string | null {
  const parsed = JSON.parse(text ?? 'null') as { beetle?: { upgradesFrom?: unknown } } | null;
  const floor = parsed?.beetle?.upgradesFrom;
  return typeof floor === 'string' && isRelease(floor) ? floor : null;
}

async function lookupFloor(fetcher: typeof fetch, version: string, signal: AbortSignal): Promise<string | null> {
  try {
    const response = await fetcher(releaseFloorUrl(version), {
      headers: { Accept: 'application/vnd.github.raw+json' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal,
    });
    return response.ok ? floorOf(await boundedText(response)) : null;
  } catch {
    return null;
  }
}

/**
 * The floor of release `version`: the recorded one, else one bounded request. `undefined` when the
 * caller abandoned it; null when GitHub did not answer with a floor.
 */
export async function readFloor(
  fetcher: typeof fetch,
  version: string,
  signal: AbortSignal,
): Promise<string | null | undefined> {
  if (!isRelease(version)) return null;
  const known = cachedFloor(version);
  if (known) return known;
  const floor = await bounded(signal, (bound) => lookupFloor(fetcher, version, bound));
  if (signal.aborted) return undefined;
  if (floor) store.set(key, JSON.stringify({ version, floor } satisfies TargetFloor));
  return floor;
}
