// Global setup for the accessibility scan: clears dist/a11y/raw/ before the run and, as the
// teardown it returns, merges the per-shot files into dist/a11y/report.json and report.md.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { A11Y_TAGS, DISABLED_RULES, GATED_IMPACTS, RAW_DIR, a11yEnabled } from './a11y.js';
import type { Finding } from './a11y.js';

const OUT_DIR = new URL('./dist/a11y/', import.meta.url);
const IMPACTS = ['critical', 'serious', 'moderate', 'minor'] as const;
const MAX_GROUPS_PER_RULE = 40;

function readRaw(): { shots: number; findings: Finding[] } {
  const files = readdirSync(RAW_DIR).filter((name) => name.endsWith('.json'));
  const findings = files.flatMap((name) => JSON.parse(readFileSync(new URL(name, RAW_DIR), 'utf8')) as Finding[]);
  return { shots: files.length, findings };
}

function countBy(findings: readonly Finding[], key: (finding: Finding) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const finding of findings) counts.set(key(finding), (counts.get(key(finding)) ?? 0) + 1);
  return counts;
}

function summaryTable(findings: readonly Finding[]): string[] {
  const rules = [...new Set(findings.map((finding) => finding.rule))].sort();
  const counts = countBy(findings, (finding) => `${finding.rule}|${finding.impact}`);
  const skins = countBy(findings, (finding) => `${finding.rule}|${finding.skin}`);
  const rows = rules.map((rule) => {
    const cells = IMPACTS.map((impact) => String(counts.get(`${rule}|${impact}`) ?? 0));
    const bySkin = `${skins.get(`${rule}|darkroom`) ?? 0} / ${skins.get(`${rule}|scarab`) ?? 0}`;
    return `| ${rule} | ${cells.join(' | ')} | ${bySkin} |`;
  });
  return ['| Rule | critical | serious | moderate | minor | darkroom / scarab |', '|---|---|---|---|---|---|', ...rows];
}

function detail(finding: Finding): string {
  const ratio =
    finding.contrastRatio === undefined ? '' : ` ratio ${finding.contrastRatio} (needs ${finding.expectedRatio})`;
  const size = finding.fontSize === undefined ? '' : ` ${finding.fontSize}px`;
  return `${ratio}${size}`.trim();
}

function ruleSection(rule: string, findings: readonly Finding[]): string[] {
  const groups = new Map<string, Finding[]>();
  for (const finding of findings) {
    const key = `${finding.selector}|${detail(finding)}`;
    groups.set(key, [...(groups.get(key) ?? []), finding]);
  }
  const sorted = [...groups.values()].sort((a, b) => b.length - a.length);
  const lines = sorted.slice(0, MAX_GROUPS_PER_RULE).map((group) => {
    const first = group[0]!;
    const shots = [...new Set(group.map((item) => `${item.skin}/${item.shot}`))];
    const listed = shots.slice(0, 4).join(', ') + (shots.length > 4 ? `, +${shots.length - 4} more` : '');
    return `- \`${first.selector}\` ${first.impact} ${detail(first)} — ${group.length}× (${listed}): ${first.summary}`;
  });
  const more =
    sorted.length > MAX_GROUPS_PER_RULE
      ? [`- … ${sorted.length - MAX_GROUPS_PER_RULE} more groups in report.json`]
      : [];
  return [`### ${rule}`, '', ...lines, ...more, ''];
}

function markdown(shots: number, findings: readonly Finding[]): string {
  const disabled = Object.entries(DISABLED_RULES).map(([rule, reason]) => `- \`${rule}\`: ${reason}`);
  const gated = findings.filter((finding) => GATED_IMPACTS.includes(finding.impact)).length;
  const rules = [...new Set(findings.map((finding) => finding.rule))].sort();
  return [
    '# Accessibility scan',
    '',
    `Shots scanned: ${shots}. Findings: ${findings.length}; gated (${GATED_IMPACTS.join('/')}): ${gated}.`,
    `axe tags: ${A11Y_TAGS.join(', ')}. Readability: \`readability-min-size\` (visible text under 12px, moderate) and`,
    '`readability-body-size` (body text under 14px, minor) are reported, not gated.',
    '',
    '## Disabled rules',
    '',
    ...(disabled.length ? disabled : ['None.']),
    '',
    '## Findings by rule (element count)',
    '',
    ...summaryTable(findings),
    '',
    '## Details',
    '',
    ...rules.flatMap((rule) =>
      ruleSection(
        rule,
        findings.filter((finding) => finding.rule === rule),
      ),
    ),
  ].join('\n');
}

function writeReport(): void {
  const { shots, findings } = readRaw();
  mkdirSync(OUT_DIR, { recursive: true });
  const report = { tags: A11Y_TAGS, disabledRules: DISABLED_RULES, gatedImpacts: GATED_IMPACTS, shots, findings };
  writeFileSync(new URL('report.json', OUT_DIR), JSON.stringify(report, null, 1));
  writeFileSync(new URL('report.md', OUT_DIR), markdown(shots, findings) + '\n');
  console.log(
    `Accessibility report: ${findings.length} findings over ${shots} shots in web/visual/dist/a11y/report.md`,
  );
}

export default function setup(): (() => void) | undefined {
  if (!a11yEnabled) return undefined;
  rmSync(RAW_DIR, { recursive: true, force: true });
  mkdirSync(RAW_DIR, { recursive: true });
  return writeReport;
}
