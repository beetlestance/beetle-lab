# Product demo

Builds the walkthrough linked from the repository README
(`.github/media/beetle-lab-demo.mp4`, the inline teaser `beetle-lab-demo.gif` and a
poster frame). It is a presentation, not a test gate: nothing here runs in CI.

Everything on screen is the real web app in the Scarab skin, answering from the
screenshot fixtures in `../world/` (contract-valid synthetic data), so no installation
is touched. Montage stills come from `../baselines/scarab/`.

## Rebuild

From `web/visual`, with the web app built (`npx vite build --config web/vite.config.ts`
from the repository root) and a Playwright Chromium available
(`PLAYWRIGHT_BROWSERS_PATH`):

```sh
npx playwright test -c demo/playwright.config.ts   # record the five clips (video + marks.json)
node demo/build.mjs --preview 2.5,20,43            # optional: still frames at chosen seconds
node demo/build.mjs                                # render 1920x1080 frames, encode MP4 and GIF
node demo/build.mjs --encode-only                  # re-encode from already rendered frames
```

`build.mjs` needs an `ffmpeg` with `libx264` (set `FFMPEG` to override). Clips are
trimmed with the `in` and `out` marks each recording writes; `presentation.html` holds
the scene timeline, captions and layout. Outputs under `web/visual/dist/` are ignored.
