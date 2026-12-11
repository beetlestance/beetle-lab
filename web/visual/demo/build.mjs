// Builds the README demo from recorded clips and screenshot baselines (see README.md).
/* global process, URL, window */
// Usage: node demo/build.mjs [--preview t1,t2,...] [--encode-only]   (run from web/visual)
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { chromium } from '@playwright/test';

const here = new URL('..', import.meta.url).pathname; // web/visual/
const build = join(here, 'dist/demo-build');
const ffmpeg = process.env.FFMPEG ?? 'ffmpeg';
const media = join(here, '../../.github/media');
const preview = process.argv.includes('--preview')
  ? process.argv[process.argv.indexOf('--preview') + 1].split(',').map(Number)
  : null;
const skin = 'scarab';

function prepare() {
  rmSync(build, { recursive: true, force: true });
  mkdirSync(join(build, 'shots'), { recursive: true });
  const clips = {};
  for (const name of ['suite', 'live', 'result', 'compare', 'search']) {
    const dir = join(here, `dist/demo-clips/clips.demo.ts-${name}-${skin}`);
    const marks = JSON.parse(readFileSync(join(dir, 'marks.json'), 'utf8'));
    const target = join(build, 'clips', name);
    mkdirSync(target, { recursive: true });
    execFileSync(ffmpeg, [
      '-loglevel',
      'error',
      '-ss',
      String(marks.in + 0.2),
      '-to',
      String(marks.out),
      '-i',
      join(dir, 'video.webm'),
      '-vf',
      'fps=30,scale=1130:706:flags=lanczos',
      '-q:v',
      '2',
      join(target, '%04d.jpg'),
    ]);
    clips[name] = readdirSync(target).length;
  }
  const shots = {
    runs: 'runs/list.visual.ts/runs-desktop.png',
    overview: 'overview/workspace.visual.ts/overview-desktop.png',
    capacity: 'settings.visual.ts/settings-installation-capacity-desktop.png',
    engines: 'overview/shell.visual.ts/engines-desktop.png',
  };
  for (const [name, path] of Object.entries(shots))
    copyFileSync(join(here, 'baselines', skin, path), join(build, 'shots', `${name}.png`));
  const assets = join(here, '../dist/assets');
  const font = (prefix) => readdirSync(assets).find((f) => f.startsWith(prefix));
  copyFileSync(join(assets, font('geist-latin-wght')), join(build, 'geist.woff2'));
  copyFileSync(join(assets, font('jetbrains-mono-latin-wght')), join(build, 'mono.woff2'));
  writeFileSync(join(build, 'manifest.json'), JSON.stringify({ clips }));
}

const types = {
  '.html': 'text/html',
  '.json': 'application/json',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};
function serve() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const path = normalize(join(here, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
      if (!path.startsWith(here) || !existsSync(path)) return res.writeHead(404).end();
      res
        .writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' })
        .end(readFileSync(path));
    }).listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function render() {
  const server = await serve();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/demo/presentation.html`);
  await page.evaluate(() => window.ready);
  const { duration, fps } = await page.evaluate(() => ({ duration: window.DURATION, fps: window.FPS }));
  const frames = join(build, preview ? 'preview' : 'frames');
  mkdirSync(frames, { recursive: true });
  const times = preview ?? Array.from({ length: Math.round(duration * fps) }, (_, i) => i / fps);
  for (const [i, t] of times.entries()) {
    await page.evaluate((time) => window.render(time), t);
    await page.screenshot({
      path: join(frames, preview ? `t${t}.png` : `${String(i + 1).padStart(5, '0')}.jpg`),
      ...(preview ? {} : { type: 'jpeg', quality: 95 }),
    });
  }
  await browser.close();
  server.close();
  return { frames, fps };
}

function encode({ frames, fps }) {
  mkdirSync(media, { recursive: true });
  const mp4 = join(media, 'beetle-lab-demo.mp4');
  execFileSync(ffmpeg, [
    '-loglevel',
    'error',
    '-y',
    '-framerate',
    String(fps),
    '-i',
    join(frames, '%05d.jpg'),
    '-vf',
    'scale=out_range=tv,format=yuv420p',
    '-c:v',
    'libx264',
    '-preset',
    'slow',
    '-crf',
    '20',
    '-movflags',
    '+faststart',
    mp4,
  ]);
  // README teaser: intro, live run, compare and the outro, small enough to show inline.
  const cuts = [
    [0, 3.9],
    [14.4, 12.6],
    [33.4, 5.6],
    [53.2, 5.3],
  ];
  execFileSync(ffmpeg, [
    '-loglevel',
    'error',
    '-y',
    ...cuts.flatMap(([ss, t]) => ['-ss', String(ss), '-t', String(t), '-i', mp4]),
    '-filter_complex',
    `${cuts.map((_, i) => `[${i}:v]`).join('')}concat=n=${cuts.length}:v=1,fps=10,scale=800:-1:flags=lanczos,split[a][b];` +
      '[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
    join(media, 'beetle-lab-demo.gif'),
  ]);
  copyFileSync(join(frames, '00600.jpg'), join(media, 'beetle-lab-demo-poster.jpg'));
}

const encodeOnly = process.argv.includes('--encode-only');
if (encodeOnly) {
  encode({ frames: join(build, 'frames'), fps: 30 });
  process.exit(0);
}
if (!preview || !existsSync(join(build, 'manifest.json'))) prepare();
const rendered = await render();
if (!preview) encode(rendered);
