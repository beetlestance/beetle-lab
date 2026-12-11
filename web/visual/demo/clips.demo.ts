// Demo clips. Each test records one video of the real app answering from fixtures.
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { NOW, expect, settle, test } from '../harness.js';
import { signedIn } from '../world/index.js';
import { agent, elapsedAtNow, installLive, tickSeconds } from '../world/runs/live.js';
import { figuresReady, livePath } from '../specs/runs/live-shared.js';
import { workspaceUrl, workspaceWorld } from '../world/overview/index.js';
import { buildCase } from '../world/results/data.js';
import { comparePath, installComparison } from '../world/results/compare.js';
import { installResult, resultPath } from '../world/results/install.js';
import { base, steady } from '../world/suites/ids.js';
import { suitesWorld } from '../world/suites/wire.js';

const pause = (page: Page, ms: number) => page.waitForTimeout(ms);
/** Seconds since this test's page (and so its video) opened, written beside the clip as `marks.json`. */
const started = new Map<string, number>();
test.beforeEach(() => {
  started.set(test.info().title, Date.now());
});
const marks: Record<string, number> = {};
function mark(name: string): void {
  marks[name] = (Date.now() - started.get(test.info().title)!) / 1000;
}
test.afterEach(() => {
  writeFileSync(test.info().outputPath('marks.json'), JSON.stringify(marks));
  for (const key of Object.keys(marks)) delete marks[key];
});
/** Scrolls by `distance` pixels in small wheel steps, so the recording reads as a smooth scroll. */
async function glide(page: Page, distance: number, steps = 40, stepMs = 30): Promise<void> {
  await page.mouse.move(720, 450);
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, distance / steps);
    await pause(page, stepMs);
  }
}

test('live', async ({ page, api }) => {
  test.setTimeout(120_000);
  agent.elapsed = elapsedAtNow;
  signedIn(api);
  installLive(api);
  await page.goto(livePath);
  await settle(page, figuresReady);
  mark('in');
  await pause(page, 1200);
  const polls = () => api.calls.filter((call) => call.operation === 'getRunLiveMetrics').length;
  for (let tick = 1; tick < 8; tick++) {
    agent.elapsed = elapsedAtNow + tick * tickSeconds;
    await page.clock.setFixedTime(new Date(Date.parse(NOW) + tick * tickSeconds * 1000));
    const before = polls();
    await expect.poll(polls, { timeout: 15_000 }).toBeGreaterThan(before);
    await pause(page, 500);
    if (tick === 4) await glide(page, 560);
  }
  await glide(page, 900);
  await pause(page, 1500);
  mark('out');
});

test('search', async ({ page, api }) => {
  workspaceWorld(api);
  // Hovering a search result prefetches the run's first event; the clip does not open it.
  api.on('listRunEvents', 'pending');
  await page.goto(workspaceUrl);
  await settle(page, async (p) => {
    await expect(p.getByText('241 ms')).toBeVisible();
    mark('in');
  });
  await pause(page, 1500);
  await page.keyboard.press('ControlOrMeta+k');
  const input = page.getByRole('searchbox', { name: 'Search commands and recent items' });
  await expect(input).toBeVisible();
  await pause(page, 600);
  await input.pressSequentially('steady', { delay: 160 });
  await expect(page.getByText('Start steady-1.2k')).toBeVisible();
  await pause(page, 1800);
  await page.keyboard.press('Escape');
  await pause(page, 400);
  await page.getByRole('radio', { name: 'Darkroom' }).click();
  await pause(page, 1600);
  await page.getByRole('radio', { name: 'Scarab' }).click();
  await pause(page, 800);
  mark('out');
});

test('suite', async ({ page, api }) => {
  suitesWorld(api);
  await page.goto(`${base}/suites/${steady.id}?tab=edit`);
  await settle(page, async (p) => {
    await expect(p.getByRole('textbox', { name: 'Name' })).toHaveValue('steady-1.2k');
    mark('in');
    await p.waitForLoadState('networkidle');
  });
  await pause(page, 1200);
  await glide(page, 700, 50);
  await pause(page, 1200);
  mark('out');
});

test('result', async ({ page, api }) => {
  const c = buildCase({ variant: 'passed' });
  installResult(api, c);
  await page.goto(resultPath(c.ids.run));
  await settle(page);
  mark('in');
  await pause(page, 1200);
  await glide(page, 1100, 60);
  await pause(page, 1200);
  mark('out');
});

test('compare', async ({ page, api }) => {
  const runs = [buildCase({ variant: 'baseline' }), buildCase({ variant: 'failed', note: 'After the cache flush' })];
  installComparison(api, runs);
  await page.goto(comparePath(runs));
  await settle(page);
  mark('in');
  await pause(page, 1200);
  await glide(page, 900, 50);
  await pause(page, 1200);
  mark('out');
});
