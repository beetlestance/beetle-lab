import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { contrast, deltaE, hueDistance, oklch } from './colour-math.js';
import { TokenScope, cssRules, styleText } from './status-css.js';
import { statusSourceIssues } from './status-sources.js';
import { roleTokenIssues, ROLES, sampleIssues } from './status-tokens.js';

/** The Scarab and Darkroom status values of cd013056, before the semantic roles existed. */
const MAIN_TOKENS = `
:root, :root[data-theme='darkroom'] { --bg: #161412; --panel: #211e1a; --amber: #f2a541; --green: #9fcf8a;
  --red: #ff7f6b; --info: #8db4e8; --warn-bg: #2a2112; --warn-line: #5a4320; }
:root[data-theme='scarab'] { --bg: #0e1513; --panel: #16211d; --amber: #5ee0a0; --green: #5ee0a0;
  --red: #ff8c7c; --info: #86b6f0; --warn-bg: #12291e; --warn-line: #1f5a41; }
:root { --accent: var(--amber); }`;
const MAIN_PRIMITIVES = `.status-running { color: var(--amber); } .status-pass { color: var(--green); }
.banner-warning { background: var(--warn-bg); border-color: var(--warn-line); }
.banner-warning .banner-title { color: var(--amber); }`;
const MAIN_ENGINES = `.engine-card-unavailable { box-shadow: inset 0 0 0 1px var(--amber); }`;

const scopeOf = (sources: Map<string, string>) => new TokenScope([...sources].map(([file, css]) => ({ file, css })));

describe('colour math', () => {
  it('matches WCAG contrast and OKLCH hues', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21);
    expect(oklch('#ff0000').h).toBeCloseTo(29.2, 0);
    expect(oklch('#5ee0a0').h).toBeGreaterThan(140);
    expect(hueDistance(350, 10)).toBe(20);
    expect(deltaE('#5ee0a0', '#5ee0a0')).toBe(0);
  });
});

describe('css reading', () => {
  it('reads innermost rules, the last selector after @import, and astro styles', () => {
    expect(cssRules('a.css', "@import 'x'; :root { --a: 1px; } @media (x) { .b { color: red } }")).toEqual([
      { file: 'a.css', selector: ':root', declarations: [['--a', '1px']] },
      { file: 'a.css', selector: '.b', declarations: [['color', 'red']] },
    ]);
    expect(styleText('c.astro', '<p>{x}</p><style>.y { color: blue; }</style>')).toBe('.y { color: blue; }');
  });

  it('resolves var() chains per skin, Scarab falling back to Darkroom then :root', () => {
    const scope = scopeOf(new Map([['t.css', MAIN_TOKENS]]));
    expect(scope.resolve('scarab', 'inset 0 0 0 1px var(--accent)')).toEqual({
      colour: '#5ee0a0',
      chain: ['--accent', '--amber'],
    });
    expect(scope.resolve('darkroom', 'var(--missing, #123456)').colour).toBe('#123456');
  });
});

describe('the bug on cd013056', () => {
  const sources = new Map([
    ['web/src/styles/tokens.css', MAIN_TOKENS],
    ['web/src/components/primitives.css', MAIN_PRIMITIVES],
    ['web/src/features/engines/engines.css', MAIN_ENGINES],
  ]);
  const issues = sampleIssues(scopeOf(sources), sources);

  it('fails: in Scarab, Running, the warning banner and Unavailable read as success', () => {
    expect(issues).toContain(
      'scarab: web/src/components/primitives.css .status-running { color } paints progress #5ee0a0, 0° from success ' +
        '#5ee0a0 (web/src/components/primitives.css .status-pass { color }); it needs 45°',
    );
    expect(issues).toContainEqual(
      expect.stringMatching(/^scarab: .*\.banner-warning \{ background \} paints warning #12291e, \d° from success/),
    );
    expect(issues).toContainEqual(
      expect.stringMatching(
        /^scarab: .*\.engine-card-unavailable \{ box-shadow \} paints warning with the brand accent --amber/,
      ),
    );
  });

  it('fails the source rule on the accent and raw palette in status rules', () => {
    expect(statusSourceIssues('primitives.css', MAIN_PRIMITIVES)).toEqual([
      'primitives.css:1: --green is a raw status colour; use --status-* tokens',
      'primitives.css:2: --warn-bg is a raw status colour; use --status-* tokens',
      'primitives.css:2: --warn-line is a raw status colour; use --status-* tokens',
      'primitives.css: .status-running { color } uses the brand accent --amber for a status; use --status-*',
      'primitives.css: .banner-warning .banner-title { color } uses the brand accent --amber for a status; use --status-*',
    ]);
    expect(roleTokenIssues(scopeOf(sources), 'scarab')).toContain(
      'scarab: --status-warning does not resolve to a #rrggbb colour',
    );
  });
});

describe('source rule', () => {
  it('allows the accent on brand rules and focus rings inside status rules', () => {
    expect(
      statusSourceIssues(
        'a.css',
        '.btn-primary { background: var(--amber); } .status-x:focus-visible { outline: var(--focus-ring); }',
      ),
    ).toEqual([]);
  });
  it('rejects literal colours in status rules and palette tokens in TSX', () => {
    expect(statusSourceIssues('a.css', '.badge-fail { color: #ff0000; }')).toEqual([
      'a.css: .badge-fail { color } uses a literal colour for a status; use --status-*',
    ]);
    expect(statusSourceIssues('a.tsx', '<i style={{ color: "var(--red)" }} />')).toEqual([
      'a.tsx:1: --red is a raw status colour; use --status-* tokens',
    ]);
  });
});

describe('the shipped tokens', () => {
  it('give every role its own hue and readable contrast in both skins', async () => {
    const tokens = await readFile('web/src/styles/tokens.css', 'utf8');
    const scope = scopeOf(new Map([['tokens.css', tokens]]));
    expect(roleTokenIssues(scope, 'darkroom')).toEqual([]);
    expect(roleTokenIssues(scope, 'scarab')).toEqual([]);
    for (const role of ROLES) expect(scope.resolve('scarab', `var(--status-${role})`).colour).toMatch(/^#/);
    // Scarab's warning is warm amber, nowhere near its success green.
    const [warning, success] = ['warning', 'success'].map((r) =>
      oklch(scope.resolve('scarab', `var(--status-${r})`).colour!),
    );
    expect(hueDistance(warning!.h, success!.h)).toBeGreaterThan(45);
  });
});
