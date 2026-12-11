// Readability probe, serialised into the page by page.evaluate, so it must stay
// self-contained (no imports, no outer variables). It lists every visible element that
// owns text, with its rendered font size and whether it reads as body text: prose (four or
// more words) in a paragraph, list item, description or cell, or any run of 80+ characters,
// as opposed to captions, labels, controls, figures and line numbers.

export interface TextSample {
  readonly selector: string;
  readonly text: string;
  readonly fontSize: number;
  readonly body: boolean;
}

export function readabilityProbe(): TextSample[] {
  const LABEL_LIKE =
    'label, legend, caption, figcaption, th, dt, small, button, summary, kbd, code, pre, nav, header, footer, ' +
    'svg, [role="button"], [role="tab"], [role="status"], [role="tooltip"], [role="columnheader"], [role="menuitem"], a';
  const BODY_BLOCK = 'p, li, dd, blockquote, td';

  function visible(element: Element): boolean {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return false;
    return element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  }
  function step(element: Element): string {
    if (element.id) return `#${CSS.escape(element.id)}`;
    const classes = [...element.classList].slice(0, 2).map((name) => `.${CSS.escape(name)}`);
    return element.tagName.toLowerCase() + classes.join('');
  }
  function selectorOf(element: Element): string {
    const parts: string[] = [];
    for (let node: Element | null = element; node && parts.length < 4; node = node.parentElement) {
      parts.unshift(step(node));
      if (node.id) break;
    }
    return parts.join(' > ');
  }
  /** Rendered size: SVG text is scaled by its viewBox, so the computed size alone is not what is seen. */
  function renderedSize(element: Element): number {
    const size = parseFloat(getComputedStyle(element).fontSize);
    const scale = element instanceof SVGGraphicsElement ? Math.abs(element.getScreenCTM()?.a ?? 1) : 1;
    return Math.round(size * scale * 100) / 100;
  }
  function isBody(element: Element, text: string): boolean {
    if (element.closest(LABEL_LIKE)) return false;
    // Prose: a sentence-like run of words, not a figure, chip, timestamp or line number.
    const words = text.split(' ').filter((word) => /[a-z]{2}/i.test(word)).length;
    return (Boolean(element.closest(BODY_BLOCK)) && words >= 4) || text.length >= 80;
  }

  const seen = new Set<Element>();
  const samples: TextSample[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement;
    const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!element || !text || seen.has(element)) continue;
    seen.add(element);
    if (!visible(element)) continue;
    const fontSize = renderedSize(element);
    samples.push({ selector: selectorOf(element), text: text.slice(0, 60), fontSize, body: isBody(element, text) });
  }
  return samples;
}
