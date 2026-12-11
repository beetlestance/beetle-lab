import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

const limit = 100;

function scrollTop(top: number) {
  (document.scrollingElement ?? document.documentElement).scrollTop = top;
}

/**
 * Scroll position for a declarative router: Back and Forward restore the position the
 * entry was left at; a new page (pushed pathname) starts at the top; replacing an entry
 * or changing only its search (tabs, dialogs, filters) keeps the reader where they are.
 */
export function useScrollRestoration() {
  const location = useLocation();
  const type = useNavigationType();
  const positions = useRef(new Map<string, number>());
  const pathname = useRef(location.pathname);
  useEffect(() => {
    const record = () => {
      const saved = positions.current;
      saved.delete(location.key);
      saved.set(location.key, window.scrollY);
      for (const key of saved.keys()) {
        if (saved.size <= limit) break;
        saved.delete(key);
      }
    };
    window.addEventListener('scroll', record, { passive: true });
    return () => window.removeEventListener('scroll', record);
  }, [location.key]);
  useLayoutEffect(() => {
    const moved = pathname.current !== location.pathname;
    pathname.current = location.pathname;
    if (type === 'POP') {
      const saved = positions.current.get(location.key);
      if (saved !== undefined) scrollTop(saved);
    } else if (type === 'PUSH' && moved && !location.hash) scrollTop(0);
  }, [location.key, location.pathname, location.hash, type]);
}
