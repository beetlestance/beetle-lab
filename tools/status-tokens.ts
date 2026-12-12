/** Token-level rule for status colours: each meaning keeps its own hue in every skin, and reads. */
import { contrast, HEX, hueDistance, oklch } from './colour-math.js';
import { SKINS, type Skin } from './site-skins.js';
import { cssRules, type Resolved, type TokenScope } from './status-css.js';

export const ROLES = ['success', 'warning', 'error', 'info', 'progress'] as const;
export type Role = (typeof ROLES)[number];

/**
 * Hue pairs that must never read as the same meaning, with the minimum OKLCH hue angle between them.
 * 45° is one named hue family (red ~30°, amber ~70°, yellow ~100°, green ~140°, blue ~250°): any closer
 * and a warning reads as a pass. Warning and error are adjacent families by design, so they need 30°.
 */
export const DISTINCT: readonly (readonly [Role, Role, number])[] = [
  ['warning', 'success', 45],
  ['error', 'success', 45],
  ['progress', 'success', 45],
  ['progress', 'warning', 45],
  ['progress', 'error', 45],
  ['warning', 'error', 30],
];
/** Below this OKLCH chroma a colour has no dependable hue (near-grey), so hue is not compared. */
export const MIN_CHROMA = 0.02;

/** Where the app and docs paint each meaning. The check resolves these, so a swapped token is caught. */
export interface Sample {
  file: string;
  selector: string;
  property: string;
  role: Role;
}
const at = (file: string, role: Role, entries: [selector: string, property: string][]): Sample[] =>
  entries.map(([selector, property]) => ({ file, selector, property, role }));
const PRIMITIVES = 'web/src/components/primitives.css';
const UPGRADE = 'web/src/features/upgrade/upgrade.css';
const ENGINES = 'web/src/features/engines/engines.css';
const ASIDES = 'site/src/styles/theme.css';
const DIAGRAMS = 'site/src/styles/diagrams.css';
export const SAMPLES: readonly Sample[] = [
  ...at(PRIMITIVES, 'success', [
    ['.status-pass', 'color'],
    ['.badge-pass', 'color'],
  ]),
  ...at(PRIMITIVES, 'progress', [['.status-running', 'color']]),
  ...at(PRIMITIVES, 'warning', [
    ['.status-warn', 'color'],
    ['.badge-warn', 'color'],
    ['.banner-warning', 'background'],
    ['.banner-warning', 'border-color'],
    ['.banner-warning .banner-title', 'color'],
  ]),
  ...at(PRIMITIVES, 'error', [
    ['.status-fail', 'color'],
    ['.badge-fail', 'color'],
    ['.banner-danger', 'border-color'],
    ['.banner-danger .banner-title', 'color'],
  ]),
  ...at(PRIMITIVES, 'info', [
    ['.status-info', 'color'],
    ['.banner-info .banner-title', 'color'],
  ]),
  ...at(ENGINES, 'warning', [
    ['.engine-card-unavailable', 'box-shadow'],
    ['.engine-unavailable', 'background'],
    ['.engine-unavailable', 'border'],
  ]),
  ...at(UPGRADE, 'warning', [
    ['.upgrade-panel', 'background'],
    ['.upgrade-panel', 'border'],
    ['.upgrade-panel-title', 'color'],
  ]),
  ...at(UPGRADE, 'error', [['.upgrade-panel-danger .upgrade-panel-title', 'color']]),
  ...at(UPGRADE, 'info', [
    ['.upgrade-panel-info .upgrade-panel-title', 'color'],
    ['.upgrade-check-status-info .upgrade-check-lead', 'color'],
  ]),
  ...at(UPGRADE, 'success', [['.upgrade-check-status-success .upgrade-check-lead', 'color']]),
  ...at(UPGRADE, 'warning', [['.upgrade-check-status-warning .upgrade-check-lead', 'color']]),
  ...at(UPGRADE, 'error', [['.upgrade-check-status-error .upgrade-check-lead', 'color']]),
  ...at(ASIDES, 'info', [['.starlight-aside--note', '--sl-color-asides-border']]),
  ...at(ASIDES, 'success', [['.starlight-aside--tip', '--sl-color-asides-border']]),
  ...at(ASIDES, 'warning', [['.starlight-aside--caution', '--sl-color-asides-border']]),
  ...at(ASIDES, 'error', [['.starlight-aside--danger', '--sl-color-asides-border']]),
  ...at(DIAGRAMS, 'success', [['.bl-chip.pass', '--dot']]),
  ...at(DIAGRAMS, 'progress', [['.bl-chip.active', '--dot']]),
  ...at(DIAGRAMS, 'error', [['.bl-chip.fail', '--dot']]),
];

/** Brand tokens: buttons, focus, selection and links. They never carry a status meaning. */
export const BRAND = /^--(?:amber|accent|on-accent|sl-color-accent)/;

const token = (role: Role, part = '') => `--status-${role}${part}`;

function distinct(a: string, b: string, minimum: number): number | undefined {
  const [p, q] = [oklch(a), oklch(b)];
  if (p.c < MIN_CHROMA || q.c < MIN_CHROMA) return undefined;
  const angle = hueDistance(p.h, q.h);
  return angle < minimum ? angle : undefined;
}

/** Contrast and hue issues of the --status-* tokens in one skin of a token scope. */
export function roleTokenIssues(scope: TokenScope, skin: Skin): string[] {
  const issues: string[] = [];
  const colour = (name: string) => {
    const value = scope.resolve(skin, `var(${name})`).colour;
    if (!value || !HEX.test(value)) issues.push(`${skin}: ${name} does not resolve to a #rrggbb colour`);
    return value && HEX.test(value) ? value : undefined;
  };
  const check = (fg: string, bg: string, minimum: number, what: string) => {
    const [f, b] = [colour(fg), colour(bg)];
    if (!f || !b) return;
    const ratio = contrast(f, b);
    if (ratio < minimum)
      issues.push(`${skin}: ${fg} on ${bg} is ${ratio.toFixed(2)}:1, under ${minimum}:1 for ${what}`);
  };
  for (const role of ROLES) {
    for (const surface of ['--bg', '--panel', token(role, '-bg')]) check(token(role), surface, 4.5, 'text');
    for (const ink of ['--ink', '--mute']) check(ink, token(role, '-bg'), 4.5, 'text');
    for (const surface of ['--bg', '--panel', token(role, '-bg')]) check(token(role, '-line'), surface, 3, 'a border');
  }
  for (const [role, other, minimum] of DISTINCT)
    for (const part of ['', '-bg', '-line']) {
      const [a, b] = [colour(token(role, part)), colour(token(other))];
      const angle = a && b ? distinct(a, b, minimum) : undefined;
      if (angle !== undefined)
        issues.push(
          `${skin}: ${token(role, part)} (${a}) is ${angle.toFixed(0)}° from ${token(other)} (${b}); ${role} needs ${minimum}° from ${other}`,
        );
    }
  return [...new Set(issues)];
}

interface Painted {
  sample: Sample;
  value: string | undefined;
  resolved: Resolved | undefined;
}
const where = (s: Sample) => `${s.file} ${s.selector} { ${s.property} }`;

/** The sample must resolve, through its own --status-<role> family and never through the brand accent. */
function routeIssue(skin: Skin, { sample, value, resolved }: Painted): string | undefined {
  if (value === undefined)
    return skin === 'darkroom' ? `${where(sample)}: missing; it paints ${sample.role}` : undefined;
  if (!resolved?.colour) return `${skin}: ${where(sample)} does not resolve to a colour`;
  const brand = resolved.chain.find((name) => BRAND.test(name));
  if (brand)
    return `${skin}: ${where(sample)} paints ${sample.role} with the brand accent ${brand} (${resolved.colour})`;
  if (!resolved.chain.some((name) => name.startsWith(token(sample.role))))
    return `${skin}: ${where(sample)} paints ${sample.role} without ${token(sample.role)}*`;
  return undefined;
}

/** First sample per distinct colour of one role. */
function coloursOf(painted: readonly Painted[], role: Role): Map<string, Sample> {
  const references = new Map<string, Sample>();
  for (const { sample, resolved } of painted)
    if (sample.role === role && resolved?.colour && !references.has(resolved.colour))
      references.set(resolved.colour, sample);
  return references;
}

function hueIssues(skin: Skin, entry: Painted, painted: readonly Painted[]): string[] {
  const colour = entry.resolved?.colour;
  if (!colour) return [];
  return DISTINCT.filter(([role]) => role === entry.sample.role).flatMap(([role, other, minimum]) =>
    [...coloursOf(painted, other)].flatMap(([reference, sample]) => {
      const angle = distinct(colour, reference, minimum);
      return angle === undefined
        ? []
        : [
            `${skin}: ${where(entry.sample)} paints ${role} ${colour}, ${angle.toFixed(0)}° from ${other} ` +
              `${reference} (${where(sample)}); it needs ${minimum}°`,
          ];
    }),
  );
}

/** Resolves every sample in every skin: right token family, never the brand accent, and a hue of its own. */
export function sampleIssues(scope: TokenScope, sources: ReadonlyMap<string, string>): string[] {
  const rules = new Map([...sources].map(([file, css]) => [file, cssRules(file, css)]));
  const valueOf = (sample: Sample) =>
    rules
      .get(sample.file)
      ?.filter((rule) => rule.selector === sample.selector)
      .flatMap((rule) => rule.declarations)
      .filter(([property]) => property === sample.property)
      .at(-1)?.[1];
  const issues = SKINS.flatMap((skin) => {
    const painted: Painted[] = SAMPLES.filter((sample) => sources.has(sample.file)).map((sample) => {
      const value = valueOf(sample);
      return { sample, value, resolved: value === undefined ? undefined : scope.resolve(skin, value) };
    });
    return painted.flatMap((entry) => [routeIssue(skin, entry), ...hueIssues(skin, entry, painted)]);
  });
  return [...new Set(issues.filter((issue): issue is string => issue !== undefined))];
}
