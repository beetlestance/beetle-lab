/** Source-level rule for status colours: status meaning goes through --status-* tokens only. */
import { cssRules, styleText } from './status-css.js';
import { BRAND } from './status-tokens.js';

/** Raw palette and retired status tokens. Only the token files may name them; everything else uses --status-*. */
export const PALETTE = /var\(\s*(--(?:green|red|info|warn|danger|error)(?:-[\w-]*)?)\s*[,)]/g;

/**
 * Selectors that paint a state rather than the brand: status dots and badges, banners and panels,
 * validation, pass/fail results, thresholds, warnings and unavailable or blocked work.
 */
export const STATUS_SELECTOR =
  /status|badge-(?:pass|fail|warn|info)|banner-|warn|danger|error|fail|pass(?:ed)?\b|success|invalid|unavailable|blocked|refused|saved|verified|alert|threshold|aside--|upgrade-panel|tone-|deletion-state|retire|bl-chip|changed|limit|diff-(?:add|del)|is-(?:done|active|over)|done|engine-sample|bl-method|verdict/i;

const RAW_COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/i;

/** One message per misuse in a stylesheet, .astro component, or TS/TSX module. */
export function statusSourceIssues(file: string, text: string): string[] {
  const issues: string[] = [];
  const line = (index: number) => text.slice(0, index).split('\n').length;
  for (const match of text.matchAll(PALETTE))
    issues.push(`${file}:${line(match.index)}: ${match[1]} is a raw status colour; use --status-* tokens`);
  if (!/\.(?:css|astro)$/.test(file)) return issues;
  for (const rule of cssRules(file, styleText(file, text))) {
    if (!STATUS_SELECTOR.test(rule.selector)) continue;
    for (const [property, value] of rule.declarations) {
      const brand = [...value.matchAll(/var\(\s*(--[\w-]+)/g)]
        .map(([, name]) => name!)
        .find((name) => BRAND.test(name));
      if (brand)
        issues.push(
          `${file}: ${rule.selector} { ${property} } uses the brand accent ${brand} for a status; use --status-*`,
        );
      else if (RAW_COLOUR.test(value) && !property.startsWith('--'))
        issues.push(`${file}: ${rule.selector} { ${property} } uses a literal colour for a status; use --status-*`);
    }
  }
  return issues;
}
