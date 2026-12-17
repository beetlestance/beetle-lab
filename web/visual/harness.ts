// Shared screenshot harness. Every test opens the built app, answers every API call from
// fixtures, fixes the clock, and takes full-page screenshots per viewport. A request
// no fixture answers fails the test, so a screen can never silently render an error state.
import { readFileSync } from 'node:fs';
import { expect, test as base } from '@playwright/test';
import type { Page, Request, Route } from '@playwright/test';
import { a11yEnabled, a11yOnly, scanPage } from './a11y.js';

/** Board sizes from Penpot: desktop 1440, phone 390, tablet 834, ultrawide 2560. */
export const viewports = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
  tablet: { width: 834, height: 1194 },
  ultrawide: { width: 2560, height: 1080 },
} as const;
export type ViewportName = keyof typeof viewports;

/** Wall clock every screen sees: matches the boards' "Today, 23:35" style times. */
export const NOW = '2026-11-07T23:40:00.000Z';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
/** A fixture reply: a JSON body (status 200), an explicit status/body, or a request left pending. */
export type Reply = Json | { status: number; body?: Json; headers?: Record<string, string> } | 'pending';
export interface Call {
  readonly operation: string;
  readonly method: string;
  readonly params: Record<string, string>;
  readonly query: URLSearchParams;
  readonly body: Json | undefined;
  /** How many times this operation was called before, counting from 0. */
  readonly index: number;
}
export type Handler = Reply | ((call: Call) => Reply);

interface Operation {
  readonly name: string;
  readonly method: string;
  readonly pattern: RegExp;
  readonly keys: readonly string[];
}
const operations: readonly Operation[] = (
  JSON.parse(readFileSync(new URL('../../contracts/api/v2/http-operations.json', import.meta.url), 'utf8')) as {
    name: string;
    method: string;
    path: string;
  }[]
).map(({ name, method, path }) => {
  const keys: string[] = [];
  const source = path.replace(/\{(\w+)\}/g, (_, key: string) => {
    keys.push(key);
    return '([^/]+)';
  });
  return { name, method, pattern: new RegExp(`^${source}$`), keys };
});
/** Literal segments ("profiles", "latest") must win over a parameter in the same position. */
const ordered = [...operations].sort((a, b) => a.keys.length - b.keys.length);

function isStatus(reply: Reply): reply is { status: number; body?: Json; headers?: Record<string, string> } {
  return typeof reply === 'object' && reply !== null && !Array.isArray(reply) && typeof reply.status === 'number';
}

/** Fixture API for one test: named operations, raw byte routes, and strict unhandled-call tracking. */
export class Api {
  private readonly handlers = new Map<string, Handler>();
  private readonly raw: { pattern: RegExp; handler: (route: Route) => Promise<void> }[] = [];
  private readonly counts = new Map<string, number>();
  readonly calls: Call[] = [];
  readonly unhandled: string[] = [];
  /** API requests the page has sent whose response it has not finished reading. */
  private readonly open = new Set<Request>();
  /** Requests left unanswered on purpose (`'pending'` replies and held raw routes). */
  private readonly held = new Set<Request>();

  /** Answers an operation by its name in http-operations.json. Later calls replace earlier ones. */
  on(operation: string, handler: Handler): this {
    if (!operations.some((op) => op.name === operation)) throw new Error(`Unknown operation ${operation}`);
    this.handlers.set(operation, handler);
    return this;
  }
  /** Byte and download routes that are not JSON operations. */
  route(pattern: RegExp, handler: (route: Route) => Promise<void>): this {
    this.raw.push({ pattern, handler });
    return this;
  }
  async install(page: Page): Promise<void> {
    pageApis.set(page, this);
    await page.route('**/api/**', (route) => this.answer(route));
    // The shell's release notice asks GitHub for the latest release. Live, a release newer than
    // the bundle would put "Update available" on every captured page, so every spec fails it;
    // a spec that shows a check's result seeds the stored check instead.
    await page.route('https://api.github.com/**', (route) => route.abort('connectionrefused'));
    const api = (request: Request) => new URL(request.url()).pathname.startsWith('/api/');
    const done = (request: Request) => {
      if (api(request)) this.open.delete(request);
    };
    page.on('request', (request) => {
      if (api(request)) this.open.add(request);
    });
    page.on('requestfinished', done);
    page.on('requestfailed', done);
  }
  /** Leaves a request unanswered on purpose; `idle` stops waiting for it. */
  hold(route: Route): void {
    this.held.add(route.request());
  }
  /** Waits until every API request the page sent, except held ones, has been answered and read. */
  async idle(): Promise<void> {
    const waiting = () => [...this.open].filter((request) => !this.held.has(request)).length;
    await expect.poll(waiting, { message: 'API requests still open' }).toBe(0);
  }
  private match(method: string, pathname: string) {
    for (const op of ordered) {
      const found = op.method === method ? op.pattern.exec(pathname) : null;
      if (found)
        return { op, params: Object.fromEntries(op.keys.map((key, i) => [key, decodeURIComponent(found[i + 1]!)])) };
    }
    return undefined;
  }
  private call(name: string, request: Request, url: URL, params: Record<string, string>): Call {
    const index = this.counts.get(name) ?? 0;
    this.counts.set(name, index + 1);
    const text = request.postData();
    const call: Call = {
      operation: name,
      method: request.method(),
      params,
      query: url.searchParams,
      body: text ? (JSON.parse(text) as Json) : undefined,
      index,
    };
    this.calls.push(call);
    return call;
  }
  private async answer(route: Route): Promise<void> {
    const request = route.request();
    const url = new URL(request.url());
    const raw = this.raw.find((entry) => entry.pattern.test(url.pathname + url.search));
    if (raw) return raw.handler(route);
    const match = this.match(request.method(), url.pathname);
    const handler = match ? this.handlers.get(match.op.name) : undefined;
    if (!match || handler === undefined) {
      this.unhandled.push(`${request.method()} ${url.pathname}${url.search}`);
      return route.fulfill({ status: 501, contentType: 'application/json', body: '{}' });
    }
    const call = this.call(match.op.name, request, url, match.params);
    const reply = typeof handler === 'function' ? handler(call) : handler;
    if (reply === 'pending') return this.hold(route); // Left unanswered: loading states.
    const { status, body, headers } = isStatus(reply) ? reply : { status: 200, body: reply, headers: undefined };
    return route.fulfill({
      status,
      headers: { 'cache-control': 'no-store', ...headers },
      contentType: 'application/json',
      body: body === undefined ? '' : JSON.stringify(body),
    });
  }
}

/** The fixture API answering each page, so `capture` can wait for its open requests. */
const pageApis = new WeakMap<Page, Api>();

export type Skin = 'darkroom' | 'scarab';
/**
 * How `capture` takes a full-page screenshot: `capture` is Playwright's `fullPage`; `grow`
 * captures a viewport grown to the page height (see `fullPageShot`). `grow` is for screens
 * that re-compose on a media change and have no viewport-sized layout.
 */
export type FullPage = 'capture' | 'grow';
interface Fixtures {
  api: Api;
  skin: Skin;
  fullPage: FullPage;
}
const fullPageModes = new WeakMap<Page, FullPage>();

/** The Playwright test with `api` (strict fixtures) and `skin` (from the project). */
export const test = base.extend<Fixtures>({
  skin: ['darkroom', { option: true }],
  fullPage: ['capture', { option: true }],
  api: async ({ page, skin, fullPage }, use) => {
    const api = new Api();
    fullPageModes.set(page, fullPage);
    // VISUAL_THROTTLE=<n> slows the page's CPU n times, to expose captures that race the app's timers.
    if (process.env.VISUAL_THROTTLE) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.VISUAL_THROTTLE) });
    }
    await page.clock.setFixedTime(new Date(NOW));
    await page.addInitScript((value) => {
      try {
        localStorage.setItem('beetle.theme', value);
      } catch {
        /* Storage unavailable: the app falls back to darkroom. */
      }
    }, skin);
    await api.install(page);
    await use(api);
    expect(api.unhandled, 'every API call needs a fixture').toEqual([]);
  },
});
export { expect };

export interface ShotOptions {
  /** Viewports to capture; defaults to desktop only. */
  readonly viewports?: readonly ViewportName[];
  /** Waits for this before each screenshot; defaults to the main landmark. */
  readonly ready?: (page: Page) => Promise<void>;
  /** Captures only the viewport instead of the full scrollable page (dialogs, menus). */
  readonly viewportOnly?: boolean;
}

/** Opens `path` and captures one screenshot per viewport, named `<name>-<viewport>.png`. */
export async function shoot(page: Page, path: string, name: string, options: ShotOptions = {}): Promise<void> {
  for (const viewport of options.viewports ?? ['desktop']) {
    await page.setViewportSize(viewports[viewport]);
    await page.goto(path);
    await settle(page, options.ready);
    if (viewport === 'phone') {
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(width, 'phone document must fit its viewport').toBeLessThanOrEqual(viewports.phone.width);
    }
    await capture(page, `${name}-${viewport}`, options);
  }
}

/** Screenshot of the current page state, for states reached by clicking or typing; then the accessibility scan. */
export async function capture(page: Page, name: string, options: Pick<ShotOptions, 'viewportOnly'> = {}) {
  await page.evaluate(() => document.fonts.ready);
  if (!a11yOnly) {
    if (options.viewportOnly) await expect(page).toHaveScreenshot(`${name}.png`);
    else {
      await scrollToTop(page);
      if (fullPageModes.get(page) === 'grow') await fullPageShot(page, `${name}.png`);
      else await expect(page).toHaveScreenshot(`${name}.png`, { fullPage: true });
    }
    await attachBaseline(`${name}.png`);
  }
  // After the screenshot settles, so the scan can never change what was captured.
  if (a11yEnabled) {
    const scan = () => scanPage(page, name, viewports);
    await (frozen.has(page) ? withNativeTimeouts(page, scan) : scan());
  }
}

/**
 * Attaches the baseline a passing `toHaveScreenshot` just matched, so dist/report.json (with the
 * copy Playwright keeps under dist/results/) carries every screenshot. Beetle Design pairs each
 * `accessibility-scan-results` attachment with the screenshot attached just before it, so the
 * scan is always attached after this.
 */
async function attachBaseline(file: string): Promise<void> {
  const info = test.info();
  await info.attach(file, { path: info.snapshotPath(file, { kind: 'screenshot' }), contentType: 'image/png' });
}

/**
 * A full-page screenshot starts from the top of the document. Typing and clicking scroll the
 * page to the element (`fill` left Suite / Edit at 267 px), and a full-page capture of a
 * scrolled page is not stable: Chromium captures beyond the viewport by resizing it, and on a
 * loaded machine the page came back elsewhere (267 px before the capture, 2113 px after it in
 * ci/visual), so fixed and sticky elements (the skip link, the save panel) landed in a
 * different place in each of the capture's attempts. At the top there is nothing to move.
 */
async function scrollToTop(page: Page): Promise<void> {
  // Instant (reduced motion sets scroll-behavior: auto), and no timer or animation frame:
  // a frozen page's clock fakes both.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => page.evaluate(() => window.scrollY), { message: 'page scrolled to the top' }).toBe(0);
}

/**
 * A full-page screenshot without Playwright's `fullPage`. Chromium captures beyond the
 * viewport by briefly emulating another one: the page sees a resize and a
 * `(max-width: 759px)` media change. The run result page switches its phone composition on
 * that query, so it re-mounts its readers and re-reads its reports mid-capture ("Loading
 * artifact inventory…", "Reading…"), and a loaded machine photographs that. Instead the
 * viewport grows to the page height at the same width, the reads that resize starts are
 * answered, and the viewport is captured; then it is restored. Pages sized by the viewport
 * (sticky bars, full-height shells) would change, so specs opt in with `fullPage: 'grow'`.
 */
async function fullPageShot(page: Page, name: string): Promise<void> {
  const size = page.viewportSize();
  if (!size) throw new Error('A full-page capture needs a viewport size');
  // Growing can lengthen a page that sizes anything by the viewport; follow it a few times.
  for (let pass = 0; pass < 3; pass++) {
    const height = Math.max(size.height, await page.evaluate(() => document.documentElement.scrollHeight));
    if (height === page.viewportSize()?.height) break;
    await page.setViewportSize({ width: size.width, height });
  }
  await pageApis.get(page)?.idle();
  await page.evaluate(() => document.fonts.ready);
  try {
    await expect(page).toHaveScreenshot(name);
  } finally {
    await page.setViewportSize(size);
  }
}

/** Page clock time at which each frozen page was paused. */
const frozen = new WeakMap<Page, number>();

/**
 * Pauses the page clock where it is, then waits for every open API request to be answered.
 * From then on no app timer (polls, refetch intervals, read deadlines, freshness expiry,
 * the 1 s elapsed counter) fires until the test calls `page.clock.runFor(ms)` or `thaw`, so a
 * page that polls cannot redraw between the state the test waited for and the screenshot,
 * however slow the machine. Date keeps its value. Reads still open are awaited and their
 * zero-delay delivery fired, but a read that only starts after a later timer never runs, so
 * freeze once the state is drawn. A frozen page must not navigate: the new document would
 * start paused.
 */
export async function freeze(page: Page): Promise<void> {
  if (!frozen.has(page)) {
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now);
    frozen.set(page, now);
  }
  await pageApis.get(page)?.idle();
  // A reply that landed after the pause is delivered by a zero-delay timer (React Query's
  // notify); fire those, and nothing later, so the frame shows every read that finished.
  await page.clock.runFor(0);
}

/** Lets the page clock run again, with Date fixed where `freeze` found it. */
export async function thaw(page: Page): Promise<void> {
  const now = frozen.get(page);
  if (now === undefined) return;
  frozen.delete(page);
  await page.clock.setFixedTime(now);
  await page.clock.resume();
}

/**
 * axe-core defers work with setTimeout(0), which never fires on a paused clock. Gives the
 * page Playwright's native timeouts for the scan only; no app timer is due meanwhile.
 */
async function withNativeTimeouts(page: Page, scan: () => Promise<void>): Promise<void> {
  const swap = (native: boolean) =>
    page.evaluate((on) => {
      const scope = globalThis as unknown as Record<string, unknown> & {
        __pwClock?: { builtins: Record<string, unknown> };
        __visualTimers?: Record<string, unknown>;
      };
      if (!scope.__pwClock) return;
      if (on) {
        scope.__visualTimers = { setTimeout: scope.setTimeout, clearTimeout: scope.clearTimeout };
        scope.setTimeout = scope.__pwClock.builtins.setTimeout;
        scope.clearTimeout = scope.__pwClock.builtins.clearTimeout;
      } else if (scope.__visualTimers) {
        Object.assign(scope, scope.__visualTimers);
        delete scope.__visualTimers;
      }
    }, native);
  await swap(true);
  try {
    await scan();
  } finally {
    await swap(false);
  }
}

export async function settle(page: Page, ready?: (page: Page) => Promise<void>): Promise<void> {
  if (ready) await ready(page);
  else {
    // Route chunks load lazily and queries settle after; loading-state cases pass their own `ready`.
    await page.waitForLoadState('networkidle');
    await expect(page.locator('main').first()).toBeVisible();
    await expect(page.getByText(/^Loading\b/)).toHaveCount(0);
  }
  await page.evaluate(() => document.fonts.ready);
}
