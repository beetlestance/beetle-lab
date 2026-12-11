import { useEffect, useState } from 'react';
import { SegmentedFilter } from './SegmentedFilter.js';

export type Skin = 'darkroom' | 'scarab';
const storageKey = 'beetle.theme';

function initialSkin(): Skin {
  try {
    if (localStorage.getItem(storageKey) === 'darkroom') return 'darkroom';
  } catch {
    /* Browser storage can be unavailable. */
  }
  return 'scarab';
}

/** The tab icon follows the skin; each skin has its own coloured favicon file. */
function applyIcon(skin: Skin): void {
  const file = skin === 'scarab' ? 'favicon-scarab.svg' : 'favicon.svg';
  document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]').forEach((link) => {
    link.href = link.href.replace(/favicon(-scarab)?\.svg$/, file);
  });
}

/** Apply the persisted visual preference even on screens without a theme control. */
export function useSkin(): [Skin, (skin: Skin) => void] {
  const [skin, setSkin] = useState<Skin>(initialSkin);
  useEffect(() => {
    document.documentElement.dataset.theme = skin;
    applyIcon(skin);
    try {
      localStorage.setItem(storageKey, skin);
    } catch {
      /* The skin remains usable in memory. */
    }
  }, [skin]);
  return [skin, setSkin];
}

/** Darkroom/Scarab skin switch. The skin is the only persisted browser preference. */
export function ThemeSwitch({ className }: { className?: string | undefined }) {
  const [skin, setSkin] = useSkin();
  return (
    <SegmentedFilter
      label="Theme"
      className={className}
      value={skin}
      onChange={setSkin}
      options={[
        { value: 'darkroom', label: 'Darkroom' },
        { value: 'scarab', label: 'Scarab' },
      ]}
    />
  );
}
