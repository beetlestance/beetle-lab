// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useSkin } from './ThemeSwitch.js';

afterEach(() => {
  cleanup();
  document.head.innerHTML = '';
  localStorage.clear();
});

function Probe({ onReady }: { onReady: (set: (skin: 'darkroom' | 'scarab') => void) => void }) {
  const [, setSkin] = useSkin();
  onReady(setSkin);
  return null;
}

it('swaps the tab icon with the skin', () => {
  document.head.innerHTML = '<link rel="icon" type="image/svg+xml" href="/favicon.svg" />';
  const link = () => document.querySelector<HTMLLinkElement>('link[rel~="icon"]')!.getAttribute('href');
  let set: (skin: 'darkroom' | 'scarab') => void = () => undefined;
  render(<Probe onReady={(next) => (set = next)} />);
  expect(link()).toMatch(/\/favicon-scarab\.svg$/);
  act(() => set('darkroom'));
  expect(link()).toMatch(/\/favicon\.svg$/);
  act(() => set('scarab'));
  expect(link()).toMatch(/\/favicon-scarab\.svg$/);
});
