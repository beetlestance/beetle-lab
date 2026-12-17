# Screenshot tests

Full-page screenshots of every screen and state of the web app, in both skins, at the
Penpot board sizes. The specs are the case list: there is no hand-written index. Each run writes
`dist/report.json` (Playwright's JSON reporter), which Beetle Design imports with its `playwright`
format together with `baselines/`. A known gap is a `test.fixme(true, 'reason')` test, not a note.
Each passing screenshot attaches its baseline, then its accessibility scan; the import archive is
`web/visual/dist` (`report.json` and `results/`, where Playwright keeps the attachment copies).

## Run

```sh
web/visual/run.sh                          # build web/dist, compare against baselines
web/visual/run.sh --update-snapshots       # write new baselines
VISUAL_SKIP_BUILD=1 web/visual/run.sh specs/runs.visual.ts --project=darkroom
web/visual/run.sh --a11y-only              # accessibility scan only, no screenshot comparison
VISUAL_A11Y=0 web/visual/run.sh            # screenshots only, no accessibility scan
VISUAL_THROTTLE=4 web/visual/run.sh --repeat-each=4 specs/runs   # 4x slower page CPU
```

`run.sh` builds the app on the host, then runs Playwright inside the pinned
`mcr.microsoft.com/playwright:v1.65.1-noble` container, so fonts and antialiasing are
identical on every machine. Never update baselines outside the container. The HTML
report lands in `web/visual/dist/report/` (open `index.html`).

## In CI

Every pull request runs `run.sh` (screenshots and the accessibility scan) as `ci/visual`,
with `VISUAL_WORKERS=4`, on an arm64 runner (`ubuntu-24.04-arm`) so it renders like the
Apple-silicon Docker hosts that write the baselines. `ci/checks` requires it. A failure
uploads `visual-report-<sha>` (14 days): the HTML report (`dist/report/`), each failed
case's expected, actual and diff PNGs and trace (`dist/results/`) and the accessibility
report. There are no retries and `maxDiffPixels` is 0.

## Updating baselines

CI never writes baselines. When a change alters screens on purpose:

1. `web/visual/run.sh --update-snapshots` (or name the specs that changed) in the
   container, on an arm64 Docker host.
2. Review every changed PNG in `git diff` and the report; an unexpected change is a bug.
3. Commit the baselines with the change and show before and after in the pull request.

## Deterministic captures

A screenshot must not depend on how fast the machine is. The app polls on timers and gives
up reads after 5 s, so a case that waits for "state drawn" and then captures can race a
poll, a deadline or a freshness expiry on a loaded runner. When a case can change on its
own after it is drawn:

- `freeze(page)` pauses the page clock where it is and waits for open API requests. No app
  timer fires again until the test calls `page.clock.runFor(ms)` or `thaw(page)`; Date keeps
  its value (`page.clock.setFixedTime` still moves it). Freeze only once the state is drawn
  (React Query delivers results through timers too) and `thaw` before navigating.
  `specs/runs/live-ticks.visual.ts` drives one poll per `runFor(2000)`; the upgrade drain
  views freeze their scrolled lists. The accessibility scan of a frozen page runs on native
  timeouts.
- `api.idle()` waits until every API request the page sent has been answered and read;
  `waitForLoadState('networkidle')` only covers the initial load. `api.hold(route)` marks a
  request a raw route leaves unanswered on purpose.
- A full-page capture briefly emulates another viewport, so the page sees a resize and a
  media change. Screens that re-compose on one (the run result page) use
  `test.use({ fullPage: 'grow' })`: the viewport grows to the page height and is captured.
- `capture` scrolls the document to the top before a full-page screenshot. Chromium's
  full-page capture resizes the viewport, and on a loaded machine a scrolled page came back
  at another offset mid-capture, moving fixed and sticky elements (the skip link, the save
  panel). Viewport-only captures keep the scroll position the test set.
- Wait for the exact text of the state under test, not a pattern an earlier state also
  matches.
- `VISUAL_THROTTLE=4` slows the page CPU to shake out new races before they reach CI.

Never add retries, raise `maxDiffPixels` or mask a region to hide motion.

## How a case works

- `serve.mjs` serves `web/dist` with an SPA fallback. It never answers `/api/`.
- `harness.ts` gives every test an `api` fixture. Each API call is matched by method and
  path against `contracts/api/v2/http-operations.json` and answered by the handler set
  with `api.on('<operationName>', reply)`. A call without a handler fails the test.
  A reply is a JSON body, `{ status, body }`, a function of the call, or `'pending'`
  (never answered: loading states). Every request to api.github.com fails, so the shell's
  release notice never shows what GitHub says today; a case that shows a check seeds it.
- The clock is fixed at `NOW` (2026-11-07 23:40 UTC), the time zone is UTC, motion is
  reduced, and the skin comes from the Playwright project (`darkroom`, `scarab`).
- `world/` holds the data the screens show. `world/index.ts` has the shared
  installation, organization and workspace (`signedIn(api)`); each family adds its own
  module (`world/runs.ts`, …) built from the contract fixtures in
  `contracts/fixtures/api/valid`. Fixture data must satisfy the API contract: the app
  validates every reply and would show an error state instead.
- `shoot(page, path, name, { viewports })` opens a route and captures
  `<name>-<viewport>.png` per viewport. For states reached by clicking or typing, act on
  the page and call `capture(page, name)`.

## Accessibility scan

Every `capture` (so every case, skin and viewport) is scanned after its screenshot
settles, so the scan never changes what was captured (`a11y.ts`):

- axe-core via `@axe-core/playwright`, WCAG 2.2 A/AA tags (`wcag2a`, `wcag2aa`, `wcag21a`,
  `wcag21aa`, `wcag22aa`), colour contrast included.
- A readability probe (`a11y-readability.ts`): visible text under 12px
  (`readability-min-size`, moderate) and body text under 14px (`readability-body-size`,
  minor). Body text is prose (four or more words) in a paragraph, list item, description or
  cell, or any run of 80+ characters, outside labels, captions, controls, navigation, code
  and charts.
- `serious` and `critical` axe violations fail the case (soft, so every viewport still
  runs); `moderate` and `minor` are only reported.
- The report lands in `web/visual/dist/a11y/`: `report.md` (counts by rule and impact,
  grouped details) and `report.json` (every finding: rule, impact, case, shot, skin,
  viewport, selector, contrast ratio, font size). `a11y-report.ts` merges the per-shot files
  from `dist/a11y/raw/` after the run. Each scan is also attached to its test as
  `accessibility-scan-results` (axe results plus readability findings, each node with a
  `boundingRect` in screenshot pixels), so `dist/report.json` carries the findings to Beetle Design.
- Rules are never switched off to pass. A rule in `DISABLED_RULES` needs a one-line reason,
  which the report repeats.

`--a11y-only` (first argument to `run.sh`, or `VISUAL_A11Y_ONLY=1`) skips screenshot
comparison, so it also runs where baselines would differ.

Baselines live in `baselines/<skin>/<spec>/`. A changed screenshot is a review item:
look at the diff in the report before accepting it with `--update-snapshots`.
