import { readFile, writeFile } from 'node:fs/promises';
import { check, format, resolveConfig } from 'prettier';
import scope from '../.source-format.json' with { type: 'json' };
import { sourceFiles } from './source-files.js';
const args = process.argv.slice(2);
if (args.length !== 1 || !['--check', '--write'].includes(args[0]!)) throw Error('Use --check or --write');
const write = args[0] === '--write';
const ignored = new Set(scope.nonProductionSegments);
function authored(input: string): boolean {
  const file = input.replaceAll('\\', '/');
  return (
    !scope.generated.some((root) => file.startsWith(root)) &&
    !file.split('/').some((part) => ignored.has(part)) &&
    !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file)
  );
}
const discovered = (await Promise.all(scope.roots.map((root) => sourceFiles(root)))).flat();
// Hand-written Markdown: docs, user site pages and root files. prettier keeps prose line breaks (`.prettierrc.json`).
// `exclude` holds pages with an open docs PR in flight; format them once it merges, then drop the entry.
const deferred = new Set<string>(scope.markdown.exclude);
const markdown = (await Promise.all(scope.markdown.roots.map((root) => sourceFiles(root, /\.mdx?$/))))
  .flat()
  .filter((file) => !deferred.has(file));
const files = [
  ...new Set([...discovered.filter(authored), ...scope.configFiles, ...markdown, ...scope.markdown.files]),
].sort();
const changed: string[] = [];
for (const file of files) {
  const source = await readFile(file, 'utf8');
  // Per file, so `.prettierrc.json` overrides (Markdown) apply.
  const settings = { ...(await resolveConfig(file)), filepath: file };
  if (await check(source, settings)) continue;
  changed.push(file);
  if (write) await writeFile(file, await format(source, settings));
}
console.log(
  `Checked ${files.length} authored production/tooling and Markdown files; ${changed.length} ${write ? 'formatted' : 'need formatting'}.`,
);
if (!write && changed.length) {
  console.error(changed.slice(0, 20).join('\n'));
  if (changed.length > 20) console.error(`... and ${changed.length - 20} more; run npm run format.`);
  process.exitCode = 1;
}
