import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { animationTiming } from './motion.js';

/**
 * A still copy of the outgoing surface: no ids or form names (so it cannot collide with
 * the live page), hidden from assistive technology and unable to take focus or clicks.
 */
function snapshot(node: HTMLElement): HTMLElement {
  const copy = node.cloneNode(true) as HTMLElement;
  for (const element of [copy, ...copy.querySelectorAll<HTMLElement>('[id], [name]')]) {
    element.removeAttribute('id');
    element.removeAttribute('name');
  }
  copy.removeAttribute('role');
  copy.setAttribute('aria-hidden', 'true');
  copy.inert = true;
  return copy;
}

/** Lays the outgoing copy over the incoming surface and fades it out; returns its cleanup. */
function dissolveOut(node: HTMLElement, copy: HTMLElement, timing: KeyframeAnimationOptions): () => void {
  const host = node.offsetParent;
  if (!(host instanceof HTMLElement)) return () => undefined;
  Object.assign(copy.style, {
    position: 'absolute',
    top: `${node.offsetTop}px`,
    left: `${node.offsetLeft}px`,
    width: `${node.offsetWidth}px`,
    margin: '0',
    pointerEvents: 'none',
  });
  host.appendChild(copy);
  const remove = () => copy.remove();
  const animation = copy.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, fill: 'forwards' });
  animation.onfinish = remove;
  animation.oncancel = remove;
  return () => {
    animation.cancel();
    remove();
  };
}

/**
 * The prototype's two-surface dissolve (`--motion-dissolve`, 220 ms): when `key` changes the
 * outgoing surface fades out over the incoming one as it fades in. The copy is taken while
 * rendering, before React replaces the old DOM. Reduced motion (zeroed token) or a browser
 * without Web Animations swaps the surfaces immediately, with no copy.
 */
export function useNavigationMotion(key: string) {
  const element = useRef<HTMLDivElement>(null);
  const shown = useRef(key);
  const outgoing = useRef<HTMLElement | null>(null);
  if (shown.current !== key) {
    shown.current = key;
    const node = element.current;
    outgoing.current = node && animationTiming(node) ? snapshot(node) : null;
  }
  useLayoutEffect(() => {
    const node = element.current;
    const copy = outgoing.current;
    outgoing.current = null;
    const timing = animationTiming(node);
    if (!node || !timing) return;
    const incoming = node.animate([{ opacity: 0 }, { opacity: 1 }], timing);
    const leave = copy ? dissolveOut(node, copy, timing) : undefined;
    return () => {
      incoming.cancel();
      leave?.();
    };
  }, [key]);
  return element;
}

/**
 * Dissolves its children when `motionKey` changes. A frame passes the key of the surface it
 * swaps (the workspace frame passes the section path), so its own heading and tabs stay still.
 */
export function PageTransition({ motionKey, children }: { motionKey: string; children: ReactNode }) {
  const motion = useNavigationMotion(motionKey);
  return <div ref={motion}>{children}</div>;
}
