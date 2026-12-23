import { useEffect, useState } from 'react';
import type { MouseEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
const sections = [
  ['summary', 'Summary'],
  ['thresholds', 'Thresholds'],
  ['endpoints', 'Endpoints'],
  ['charts', 'Charts'],
  ['target', 'Target runtime'],
  ['profiles', 'Profiles'],
  ['report', 'Report'],
  ['artifacts', 'Artifacts'],
  ['diagnostics', 'Diagnostics'],
] as const;
export type Section = (typeof sections)[number][0];
const sectionFromHash = (hash: string) => sections.find(([id]) => hash === `#result-${id}`)?.[0];
const modified = (event: MouseEvent<HTMLAnchorElement>) =>
  event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/**
 * Glides to a section (instant under reduced motion), records the hash as a history entry and
 * moves focus there. Modified clicks keep the native anchor (new tab, copy link).
 */
function glide(event: MouseEvent<HTMLAnchorElement>, id: Section, go: (hash: string) => void): void {
  const target = document.getElementById(`result-${id}`);
  if (modified(event) || !target) return;
  event.preventDefault();
  target.scrollIntoView?.({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });
  go(`#result-${id}`);
}

/** Anchors keep their href and history entry; selection also follows hash navigation. */
export function ResultSectionNav({
  onSelect,
  archiveMissing,
  hideTarget,
  hideProfiles,
  recoveredCharts,
}: {
  onSelect(section: Section): void;
  archiveMissing?: boolean;
  hideTarget?: boolean;
  hideProfiles?: boolean;
  recoveredCharts?: boolean;
}) {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const [selected, setSelected] = useState<Section>(() => sectionFromHash(hash) ?? 'summary');
  useEffect(() => {
    setSelected(sectionFromHash(hash) ?? 'summary');
    const changed = () => setSelected(sectionFromHash(window.location.hash) ?? 'summary');
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, [hash]);
  const available = sections.filter(([id]) => {
    if (archiveMissing && (id === 'endpoints' || (id === 'charts' && !recoveredCharts))) return false;
    if (id === 'profiles') return !hideProfiles;
    return !hideTarget || id !== 'target';
  });
  const active = available.some(([id]) => id === selected) ? selected : 'summary';
  return (
    <nav className="result-nav" aria-label="Result sections">
      {available.map(([id, label]) => (
        <a
          key={id}
          href={`#result-${id}`}
          aria-current={active === id ? 'location' : undefined}
          onClick={(event) => {
            setSelected(id);
            onSelect(id);
            glide(event, id, (next) => navigate({ hash: next }, { preventScrollReset: true }));
          }}
        >
          {label}
        </a>
      ))}
    </nav>
  );
}
