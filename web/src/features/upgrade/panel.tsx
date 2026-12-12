import type { ReactNode } from 'react';

/**
 * An upgrade phase panel: a header row with the title and a one-line summary, a body of
 * any height, and a footer row with the actions at the bottom right. An action is never
 * centred against content of variable height.
 */
export function UpgradePanel({
  tone = 'warning',
  title,
  summary,
  actions,
  children,
}: {
  tone?: 'warning' | 'info' | 'danger';
  title: string;
  summary: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className={`upgrade-panel upgrade-panel-${tone}`} aria-label={title}>
      <header className="upgrade-panel-header">
        <p className="upgrade-panel-title">{title}</p>
        <p className="upgrade-panel-summary">{summary}</p>
      </header>
      {children && <div className="upgrade-panel-body">{children}</div>}
      {actions && <footer className="upgrade-panel-actions">{actions}</footer>}
    </section>
  );
}
