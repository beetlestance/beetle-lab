/**
 * Release notices: the browser (never the backend, which has no internet) asks GitHub for
 * the latest published release at most once a day, and remembers which installed version
 * this browser has already seen. Everything lives in localStorage; nothing is sent.
 */
export const latestReleaseUrl = 'https://api.github.com/repos/beetlestance/beetle-lab/releases/latest';
export const releaseNotesUrl = (version: string) =>
  `https://github.com/beetlestance/beetle-lab/releases/tag/v${version}`;
export const whatsNewPath = '/docs/reference/release-notes/';
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 512 * 1024;

const keys = {
  check: 'beetle.updates.check',
  latest: 'beetle.updates.latest',
  dismissed: 'beetle.updates.dismissed',
  seen: 'beetle.release.seen',
  whatsNew: 'beetle.release.whatsNew',
} as const;

/** The web bundle's own version, stamped by vite.config.ts; null in tests and unstamped builds. */
export const bundledVersion: string | null =
  typeof import.meta.env.BEETLE_VERSION === 'string' ? (import.meta.env.BEETLE_VERSION as string) : null;

type Version = { core: [number, number, number]; pre: string[] };
const pattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/u;

export function parseVersion(text: string | null | undefined): Version | null {
  const match = text ? pattern.exec(text) : null;
  if (!match) return null;
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ? match[4].split('.') : [] };
}
export const isRelease = (text: string | null | undefined) => parseVersion(text)?.pre.length === 0;

function compareIdentifier(a: string, b: string): number {
  const numeric = /^\d+$/u;
  if (numeric.test(a) && numeric.test(b)) return Math.sign(Number(a) - Number(b));
  if (numeric.test(a) !== numeric.test(b)) return numeric.test(a) ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}
/** Semantic-version order; a prerelease (`2.1.0-dev`) sorts before its release. Null when either is invalid. */
export function compareVersions(a: string, b: string): number | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  for (let index = 0; index < 3; index += 1) {
    const order = Math.sign(left.core[index]! - right.core[index]!);
    if (order) return order;
  }
  if (!left.pre.length || !right.pre.length) return Math.sign(right.pre.length - left.pre.length);
  for (let index = 0; index < Math.min(left.pre.length, right.pre.length); index += 1) {
    const order = compareIdentifier(left.pre[index]!, right.pre[index]!);
    if (order) return order;
  }
  return Math.sign(left.pre.length - right.pre.length);
}
export const isNewer = (candidate: string, than: string) => compareVersions(candidate, than) === 1;

/** localStorage that never throws: blocked or full storage reads as absent and drops writes. */
export const store = {
  get(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string | null): boolean {
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  },
};

export const checksEnabled = () => store.get(keys.check) !== 'off';
export const setChecksEnabled = (on: boolean) => store.set(keys.check, on ? null : 'off');
export const dismissedUpdate = () => store.get(keys.dismissed);
export const dismissUpdate = (version: string) => store.set(keys.dismissed, version);
export const dismissWhatsNew = () => store.set(keys.whatsNew, null);

type Latest = { checkedAt: number; version: string | null };
export function cachedLatest(): Latest | null {
  try {
    const value = JSON.parse(store.get(keys.latest) ?? 'null') as Partial<Latest> | null;
    if (!value || typeof value.checkedAt !== 'number' || !Number.isFinite(value.checkedAt)) return null;
    return { checkedAt: value.checkedAt, version: isRelease(value.version) ? value.version! : null };
  } catch {
    return null;
  }
}

/**
 * The installed version this browser should introduce, or null. A browser's first visit
 * only records the version; a later visit on a newer release keeps the card until dismissed.
 */
export function pendingWhatsNew(installed: string): string | null {
  if (!isRelease(installed)) return null;
  const seen = store.get(keys.seen);
  if (seen !== installed) {
    if (!store.set(keys.seen, installed)) return null;
    if (seen !== null && isNewer(installed, seen)) store.set(keys.whatsNew, installed);
  }
  return store.get(keys.whatsNew) === installed ? installed : null;
}

async function boundedText(response: Response): Promise<string | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** The latest published release version from GitHub, or null on any failure. Sends no identifiers. */
export async function fetchLatest(fetcher: typeof fetch, signal: AbortSignal): Promise<string | null> {
  try {
    const response = await fetcher(latestReleaseUrl, {
      headers: { Accept: 'application/vnd.github+json' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal,
    });
    if (!response.ok) return null;
    const text = await boundedText(response);
    const release = JSON.parse(text ?? 'null') as { tag_name?: unknown; draft?: unknown; prerelease?: unknown };
    if (!release || release.draft === true || release.prerelease === true) return null;
    const tag = typeof release.tag_name === 'string' ? /^v(\d+\.\d+\.\d+)$/u.exec(release.tag_name) : null;
    return tag && isRelease(tag[1]) ? tag[1]! : null;
  } catch {
    return null;
  }
}

const fresh = (cached: Latest | null, now: number): boolean =>
  !!cached && now >= cached.checkedAt && now - cached.checkedAt < CHECK_INTERVAL_MS;

/**
 * The newest known release: the cached answer while it is under 24 hours old, otherwise one
 * request whose outcome (even a failure) is cached so the next attempt waits a day. A request
 * abandoned by the caller is not recorded. Without writable storage no request is made,
 * since the daily limit could not hold.
 */
export async function latestRelease(
  fetcher: typeof fetch,
  signal: AbortSignal,
  now = Date.now(),
): Promise<string | null> {
  const cached = cachedLatest();
  if (fresh(cached, now)) return cached!.version;
  if (!store.set(keys.latest, store.get(keys.latest) ?? '{}')) return null;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
  const stop = () => timeout.abort();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const version = (await fetchLatest(fetcher, timeout.signal)) ?? cached?.version ?? null;
    if (signal.aborted) return null;
    store.set(keys.latest, JSON.stringify({ checkedAt: now, version }));
    return version;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}
