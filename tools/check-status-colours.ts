import { readFile } from 'node:fs/promises';
import { SKINS } from './site-skins.js';
import { sourceFiles } from './source-files.js';
import { TokenScope } from './status-css.js';
import { statusSourceIssues } from './status-sources.js';
import { roleTokenIssues, SAMPLES, sampleIssues } from './status-tokens.js';

/** The app and the docs site are checked as two token scopes: each skin file with the styles it paints. */
const TOKENS = { app: 'web/src/styles/tokens.css', site: 'site/src/styles/skins.css' } as const;
const read = async (files: string[]) =>
  new Map(await Promise.all(files.map(async (f) => [f, await readFile(f, 'utf8')] as const)));
const app = await read([
  TOKENS.app,
  ...(await sourceFiles('web/src', /\.(?:css|tsx?)$/)).filter((f) => f !== TOKENS.app),
]);
const site = await read([
  TOKENS.site,
  ...(await sourceFiles('site/src', /\.(?:css|astro)$/)).filter((f) => f !== TOKENS.site),
]);

const failures: string[] = [];
for (const { file } of SAMPLES)
  if (!app.has(file) && !site.has(file)) failures.push(`${file}: a status sample file is missing`);
for (const [name, sources] of [
  ['app', app],
  ['site', site],
] as const) {
  const css = [...sources].filter(([file]) => file.endsWith('.css')).map(([file, text]) => ({ file, css: text }));
  const scope = new TokenScope(css);
  for (const skin of SKINS) failures.push(...roleTokenIssues(scope, skin).map((issue) => `${TOKENS[name]}: ${issue}`));
  failures.push(...sampleIssues(scope, sources));
  for (const [file, text] of sources) if (file !== TOKENS[name]) failures.push(...statusSourceIssues(file, text));
}
if (failures.length) throw new Error(`Status colours:\n${failures.join('\n')}`);
console.log(`Checked status colour tokens in ${SKINS.length} skins and ${app.size + site.size} app and docs sources.`);
