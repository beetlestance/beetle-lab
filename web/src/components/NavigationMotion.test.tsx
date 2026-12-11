// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { PageTransition } from './NavigationMotion.js';

const timing = vi.hoisted(() => ({ value: { duration: 220, easing: 'ease-out' } as KeyframeAnimationOptions | null }));
vi.mock('./motion.js', () => ({ animationTiming: () => timing.value }));

interface FakeAnimation {
  element: Element;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  onfinish: (() => void) | null;
  oncancel: (() => void) | null;
  cancel: () => void;
}
let animations: FakeAnimation[] = [];
beforeEach(() => {
  animations = [];
  timing.value = { duration: 220, easing: 'ease-out' };
  // jsdom has no Web Animations or layout; the host is the positioned ancestor.
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get: () => document.body });
  HTMLElement.prototype.animate = function (this: Element, keyframes, options) {
    const animation: FakeAnimation = {
      element: this,
      keyframes: keyframes as Keyframe[],
      options: options as KeyframeAnimationOptions,
      onfinish: null,
      oncancel: null,
      cancel: () => animation.oncancel?.(),
    };
    animations.push(animation);
    return animation as unknown as Animation;
  };
});
afterEach(() => {
  cleanup();
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent;
});

function PathTransition({ children }: { children: ReactNode }) {
  return <PageTransition motionKey={useLocation().pathname}>{children}</PageTransition>;
}
function pages() {
  return render(
    <MemoryRouter initialEntries={['/a']}>
      <PathTransition>
        <Routes>
          <Route
            path="/a"
            element={
              <section aria-labelledby="a-title">
                <h1 id="a-title">Page A</h1>
                <input type="radio" name="view" defaultChecked aria-label="Choice" />
                <Link to="/b">Go to B</Link>
              </section>
            }
          />
          <Route path="/b" element={<h1>Page B</h1>} />
        </Routes>
      </PathTransition>
    </MemoryRouter>,
  );
}
const outgoing = () => document.body.querySelector<HTMLElement>('[aria-hidden="true"]');

describe('page dissolve', () => {
  it('fades the outgoing page out over the incoming page for the dissolve duration', () => {
    pages();
    expect(animations).toHaveLength(1); // first page: entrance only
    fireEvent.click(screen.getByRole('link', { name: 'Go to B' }));
    expect(screen.getByRole('heading', { name: 'Page B' })).toBeVisible();
    const copy = outgoing();
    expect(copy).toHaveTextContent('Page A');
    expect(copy?.inert).toBe(true);
    expect(copy?.querySelector('[id], [name]')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Page A' })).not.toBeInTheDocument();
    const [incoming, leaving] = animations.slice(1);
    expect(incoming?.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(leaving?.element).toBe(copy);
    expect(leaving?.keyframes).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    expect(leaving?.options.duration).toBe(220);
    act(() => leaving?.onfinish?.());
    expect(outgoing()).toBeNull();
  });
  it('swaps pages immediately with no copy under reduced motion', () => {
    timing.value = null;
    pages();
    fireEvent.click(screen.getByRole('link', { name: 'Go to B' }));
    expect(screen.getByRole('heading', { name: 'Page B' })).toBeVisible();
    expect(outgoing()).toBeNull();
    expect(animations).toHaveLength(0);
  });
  it('removes a copy that is still fading when the view unmounts', () => {
    const view = pages();
    fireEvent.click(screen.getByRole('link', { name: 'Go to B' }));
    expect(outgoing()).not.toBeNull();
    view.unmount();
    expect(outgoing()).toBeNull();
  });
});
