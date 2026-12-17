// Accessibility scan for every screenshot case: axe-core (WCAG 2.2 A/AA, colour contrast
// included) plus a readability check for small text. Runs after the screenshot settles, so
// it never changes pixels. Serious and critical axe violations fail the case; everything
// is written to dist/a11y/raw/ and merged into dist/a11y/report.{json,md} by a11y-report.ts.
// Each scan is also attached to its test as `accessibility-scan-results` (the axe results, with
// readability findings as extra violations and each node's `boundingRect` in screenshot pixels),
// which the JSON reporter carries into dist/report.json for Beetle Design's Playwright import.
import { mkdirSync, writeFileSync } from 'node:fs';
import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { readabilityProbe } from './a11y-readability.js';
import type { TextSample } from './a11y-readability.js';

type AxeResults = Awaited<ReturnType<AxeBuilder['analyze']>>;
type Result = AxeResults['violations'][number];
type NodeResult = Result['nodes'][number];

export const A11Y_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] as const;
/** Rules switched off, each with the reason the report repeats. Empty: nothing is suppressed. */
export const DISABLED_RULES: Readonly<Record<string, string>> = {};
/** Impacts that fail the case; lower impacts are only reported. */
export const GATED_IMPACTS: readonly string[] = ['serious', 'critical'];
export const RAW_DIR = new URL('./dist/a11y/raw/', import.meta.url);

/** One reported problem: an axe violation node or a readability finding. */
export interface Finding {
  readonly rule: string;
  readonly impact: string;
  readonly case: string;
  readonly shot: string;
  readonly skin: string;
  readonly viewport: string;
  readonly selector: string;
  readonly summary: string;
  readonly contrastRatio?: number;
  readonly expectedRatio?: string;
  readonly fontSize?: number;
}

/** `VISUAL_A11Y_ONLY=1` skips screenshot comparison; `VISUAL_A11Y=0` skips the scan. */
export const a11yOnly = process.env.VISUAL_A11Y_ONLY === '1';
export const a11yEnabled = a11yOnly || process.env.VISUAL_A11Y !== '0';

interface Where {
  readonly case: string;
  readonly shot: string;
  readonly skin: string;
  readonly viewport: string;
}

interface ContrastData {
  readonly contrastRatio?: number;
  readonly expectedContrastRatio?: string;
}

function contrastOf(nodeAny: readonly { data?: unknown }[]): ContrastData {
  const data = nodeAny.find((check) => check.data && typeof check.data === 'object')?.data as ContrastData | undefined;
  return data ?? {};
}

function axeFindings(result: AxeResults, where: Where): Finding[] {
  return result.violations.flatMap((violation) =>
    violation.nodes.map((node) => {
      const contrast = contrastOf(node.any);
      return {
        ...where,
        rule: violation.id,
        impact: node.impact ?? violation.impact ?? 'minor',
        selector: node.target.map(String).join(' '),
        summary: (node.failureSummary ?? violation.help).replace(/\s+/g, ' ').trim(),
        ...(contrast.contrastRatio === undefined ? {} : { contrastRatio: contrast.contrastRatio }),
        ...(contrast.expectedContrastRatio === undefined ? {} : { expectedRatio: contrast.expectedContrastRatio }),
      };
    }),
  );
}

async function runAxe(page: Page): Promise<AxeResults> {
  const builder = new AxeBuilder({ page }).withTags([...A11Y_TAGS]);
  const disabled = Object.keys(DISABLED_RULES);
  if (disabled.length) builder.disableRules(disabled);
  return builder.analyze();
}

interface BoundingRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The node's box in document pixels, which are screenshot pixels: full-page captures start at
 * the top and `scale: 'css'` keeps one CSS pixel per image pixel. Shadow-DOM and frame targets
 * (nested selectors) get no box; their finding keeps its selector.
 */
async function boundingRect(page: Page, target: NodeResult['target']): Promise<BoundingRect | undefined> {
  const [selector] = target;
  if (target.length !== 1 || typeof selector !== 'string') return undefined;
  const box = await page
    .locator(selector)
    .first()
    .boundingBox({ timeout: 1000 })
    .catch(() => null);
  if (!box) return undefined;
  const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
  return { left: box.x + scroll.x, top: box.y + scroll.y, width: box.width, height: box.height };
}

async function withRects(page: Page, violations: readonly Result[]): Promise<Result[]> {
  const out: Result[] = [];
  for (const violation of violations) {
    const nodes: NodeResult[] = [];
    for (const node of violation.nodes) {
      const rect = await boundingRect(page, node.target);
      nodes.push(rect ? ({ ...node, boundingRect: rect } as NodeResult) : node);
    }
    out.push({ ...violation, nodes });
  }
  return out;
}

/** Readability findings in axe's violation shape, so the attachment carries them too. */
function readabilityViolations(findings: readonly Finding[]): Result[] {
  const rules = [...new Set(findings.map((finding) => finding.rule))];
  return rules.map((rule) => {
    const own = findings.filter((finding) => finding.rule === rule);
    const help = rule === 'readability-min-size' ? 'Text is at least 12px' : 'Body text is at least 14px';
    const nodes = own.map((finding) => ({
      target: [finding.selector],
      html: '',
      impact: finding.impact,
      failureSummary: finding.summary,
      any: [],
      all: [],
      none: [],
    }));
    return {
      id: rule,
      impact: own[0]?.impact,
      help,
      description: help,
      helpUrl: '',
      tags: ['beetle-readability'],
      nodes,
    } as Result;
  });
}

async function attachScan(page: Page, info: TestInfo, shot: string, result: AxeResults, readability: Finding[]) {
  const violations = await withRects(page, [...result.violations, ...readabilityViolations(readability)]);
  const body = { ...result, passes: [], inapplicable: [], incomplete: [], violations, shot };
  await info.attach('accessibility-scan-results', { body: JSON.stringify(body), contentType: 'application/json' });
}

function readabilityFindings(samples: readonly TextSample[], where: Where): Finding[] {
  return samples.flatMap((sample): Finding[] => {
    const base = { ...where, selector: sample.selector, fontSize: sample.fontSize };
    const text = JSON.stringify(sample.text);
    if (sample.fontSize < 12)
      return [
        { ...base, rule: 'readability-min-size', impact: 'moderate', summary: `${sample.fontSize}px text ${text}` },
      ];
    if (sample.body && sample.fontSize < 14)
      return [
        { ...base, rule: 'readability-body-size', impact: 'minor', summary: `${sample.fontSize}px body text ${text}` },
      ];
    return [];
  });
}

function viewportName(page: Page, known: Readonly<Record<string, { width: number; height: number }>>): string {
  const size = page.viewportSize();
  if (!size) return 'unknown';
  const name = Object.entries(known).find(([, value]) => value.width === size.width && value.height === size.height);
  return name?.[0] ?? `${size.width}x${size.height}`;
}

function rawFile(where: Where, testId: string): URL {
  const slug = `${where.skin}-${testId}-${where.shot}`.replace(/[^\w.-]+/g, '_');
  return new URL(`${slug}.json`, RAW_DIR);
}

/** Scans the settled page; fails the case softly on gated impacts so every viewport still runs. */
export async function scanPage(
  page: Page,
  shot: string,
  known: Readonly<Record<string, { width: number; height: number }>>,
): Promise<void> {
  const info = test.info();
  const where: Where = {
    case: info.titlePath.slice(1).join(' › '),
    shot,
    skin: info.project.name,
    viewport: viewportName(page, known),
  };
  const samples = await page.evaluate(readabilityProbe);
  const result = await runAxe(page);
  const readability = readabilityFindings(samples, where);
  const findings = [...axeFindings(result, where), ...readability];
  await attachScan(page, info, shot, result, readability);
  mkdirSync(RAW_DIR, { recursive: true });
  writeFileSync(rawFile(where, info.testId), JSON.stringify(findings, null, 1));
  const gated = findings.filter((finding) => GATED_IMPACTS.includes(finding.impact));
  const lines = gated.map((finding) => `${finding.impact} ${finding.rule} ${finding.selector}: ${finding.summary}`);
  expect.soft(lines, `${shot}: serious/critical accessibility violations`).toEqual([]);
}
