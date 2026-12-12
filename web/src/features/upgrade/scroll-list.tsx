import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

/** How many items the region shows down to its bottom edge, or null when nothing overflows. */
function visibleCount(region: HTMLElement): number | null {
  if (region.scrollHeight <= region.clientHeight + 1) return null;
  const bottom = region.getBoundingClientRect().bottom;
  return [...region.querySelectorAll('li')].filter((item) => item.getBoundingClientRect().bottom <= bottom + 1).length;
}

/**
 * A bounded, keyboard-scrollable list region (about 240 px, more in a dialog) with a
 * visible edge and "K of M shown" while it scrolls. Never grows its panel without limit.
 */
export function ScrollList({
  label,
  total,
  tall = false,
  children,
}: {
  label: string;
  total: number;
  tall?: boolean;
  children: ReactNode;
}) {
  const region = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<number | null>(null);
  const measure = useCallback(() => {
    if (region.current) setShown(visibleCount(region.current));
  }, []);
  useEffect(() => {
    measure();
    const node = region.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [measure, total]);
  return (
    <div className="upgrade-scroll">
      <div
        ref={region}
        className={tall ? 'upgrade-scroll-region upgrade-scroll-tall' : 'upgrade-scroll-region'}
        role="region"
        aria-label={label}
        tabIndex={0}
        onScroll={measure}
      >
        {children}
      </div>
      {shown !== null && (
        <p className="upgrade-scroll-count">
          {shown.toLocaleString()} of {total.toLocaleString()} shown{shown < total ? ' · scroll for more' : ''}
        </p>
      )}
    </div>
  );
}
