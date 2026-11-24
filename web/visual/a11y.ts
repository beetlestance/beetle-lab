// Accessibility scan for every screenshot case: axe-core (WCAG 2.2 A/AA, colour contrast
// included) plus a readability check for small text. Runs after the screenshot settles, so
// it never changes pixels. Serious and critical axe violations fail the case; everything
// is written to dist/a11y/raw/ and merged into dist/a11y/report.{json,md} by a11y-report.ts.
import { mkdirSync, writeFileSync } from 'node:fs';
import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readabilityProbe } from './a11y-readability.js';
import type { TextSample } from './a11y-readability.js';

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

async function axeFindings(page: Page, where: Where): Promise<Finding[]> {
  const builder = new AxeBuilder({ page }).withTags([...A11Y_TAGS]);
  const disabled = Object.keys(DISABLED_RULES);
  if (disabled.length) builder.disableRules(disabled);
  const result = await builder.analyze();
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
  const findings = [...(await axeFindings(page, where)), ...readabilityFindings(samples, where)];
  mkdirSync(RAW_DIR, { recursive: true });
  writeFileSync(rawFile(where, info.testId), JSON.stringify(findings, null, 1));
  const gated = findings.filter((finding) => GATED_IMPACTS.includes(finding.impact));
  const lines = gated.map((finding) => `${finding.impact} ${finding.rule} ${finding.selector}: ${finding.summary}`);
  expect.soft(lines, `${shot}: serious/critical accessibility violations`).toEqual([]);
}
