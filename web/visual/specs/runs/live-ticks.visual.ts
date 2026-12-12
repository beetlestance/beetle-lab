// Successive live polls. The app polls the agent every 2 s and reads the wall clock
// through Date. Once the first frame is drawn the page clock is paused (`freeze`), and
// each tick moves the agent clock (what the fixture replies with) and Date together, then
// runs the page clock by one poll interval: exactly one poll fires, and nothing else can.
//
// On real timers a slow machine broke this. Polls kept landing between "tick drawn" and the
// screenshot, and one that outlived its 5 s deadline, or a frame kept past its 6 s
// freshness (a slow capture and accessibility scan), turned the feed stale. The next good
// frame then re-read the recorded history at the advanced agent clock, which moved the
// newest end of every chart and the "recorded observations" count.
import { NOW, capture, expect, freeze, settle, test, viewports } from '../../harness.js';
import { signedIn } from '../../world/index.js';
import { agent, elapsedAtNow, installLive, tickSeconds } from '../../world/runs/live.js';
import { figuresReady, livePath } from './live-shared.js';

const clock = (seconds: number) =>
  `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
/** The app's live poll interval (useLiveMetrics). */
const pollMs = 2000;

test('live-run-ticks', async ({ page, api }) => {
  test.setTimeout(120_000);
  agent.elapsed = elapsedAtNow;
  signedIn(api);
  installLive(api);
  await page.setViewportSize(viewports.desktop);
  await page.goto(livePath);
  await settle(page, figuresReady);
  await freeze(page);
  const polls = () => api.calls.filter((call) => call.operation === 'getRunLiveMetrics').length;
  for (let tick = 0; tick < 8; tick++) {
    const seconds = elapsedAtNow + tick * tickSeconds;
    if (tick > 0) {
      agent.elapsed = seconds;
      await page.clock.setFixedTime(new Date(Date.parse(NOW) + tick * tickSeconds * 1000));
      const before = polls();
      // The app schedules each poll 2 s after the previous one settles, so one is due.
      await page.clock.runFor(pollMs);
      await expect.poll(polls, { message: 'one poll per interval' }).toBe(before + 1);
      await api.idle();
    }
    await expect(page.getByText(`${clock(seconds)} elapsed`)).toBeVisible();
    await expect(page.getByText(`now ${clock(seconds)}`)).toBeVisible();
    await capture(page, `live-run-ticks-0${tick + 1}-desktop`);
  }
});
