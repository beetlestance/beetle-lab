/** Minimal CSS reading for the status-colour checks: flat rules and skin-aware token resolution. */
import { SKINS, skinTokens, type Skin } from './site-skins.js';

export interface CssRule {
  file: string;
  selector: string;
  declarations: [property: string, value: string][];
}

const normalise = (text: string) => text.trim().replace(/\s+/g, ' ');

/** Innermost `selector { declarations }` blocks, so rules inside @media and @keyframes are read too. */
export function cssRules(file: string, css: string): CssRule[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: CssRule[] = [];
  for (const [, selector, body] of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations = [...body!.matchAll(/([\w-]+)\s*:\s*([^;]+)(?:;|$)/g)].map(
      ([, property, value]) => [property!, normalise(value!)] as [string, string],
    );
    rules.push({ file, selector: normalise(selector!.replace(/^[\s\S]*;/, '')), declarations });
  }
  return rules;
}

/** CSS inside the `<style>` elements of an .astro component; other files are returned whole. */
export function styleText(file: string, text: string): string {
  if (!file.endsWith('.astro')) return text;
  return [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(([, css]) => css).join('\n');
}

export interface Resolved {
  colour: string | undefined;
  /** Custom properties followed, outermost first. */
  chain: string[];
}

/** Custom properties as each skin sees them: the skin block, then Darkroom (the :root fallback), then shared :root rules. */
export class TokenScope {
  private readonly skins: Record<Skin, Map<string, string>>;
  private readonly shared = new Map<string, string>();

  constructor(sources: readonly { file: string; css: string }[]) {
    this.skins = { darkroom: new Map(), scarab: new Map() };
    for (const { file, css } of sources) {
      const tokens = skinTokens(css);
      for (const skin of SKINS) for (const [name, value] of tokens[skin]) this.skins[skin].set(name, value);
      for (const rule of cssRules(file, css))
        if (/^:root(?:\s*,\s*:root\[data-theme\])?$/.test(rule.selector))
          for (const [name, value] of rule.declarations)
            if (name.startsWith('--')) this.shared.set(name, value.toLowerCase());
    }
  }

  lookup(skin: Skin, name: string): string | undefined {
    return this.skins[skin].get(name) ?? this.skins.darkroom.get(name) ?? this.shared.get(name);
  }

  /** Follows the first var() of a value (or its literal colour) to a #rrggbb colour. */
  resolve(skin: Skin, value: string, chain: string[] = []): Resolved {
    const literal = value.match(/#[0-9a-f]{6}\b/i);
    const reference = value.match(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\))?[^()]*))?\)/);
    if (!reference || (literal && literal.index! < reference.index!))
      return { colour: literal?.[0].toLowerCase(), chain };
    const [, name, fallback] = reference;
    if (chain.includes(name!)) return { colour: undefined, chain };
    const next = this.lookup(skin, name!);
    if (next !== undefined) return this.resolve(skin, next, [...chain, name!]);
    return fallback ? this.resolve(skin, fallback, [...chain, name!]) : { colour: undefined, chain: [...chain, name!] };
  }
}
