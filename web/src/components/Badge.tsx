import type { ReactNode } from 'react';
import './primitives.css';

export type BadgeTone = 'neutral' | 'strong' | 'accent' | 'warn' | 'pass' | 'fail' | 'history';

/** Pill chip for tags, counts and labels such as "Latest" or "This run". `accent` is a brand highlight, not a status. */
export function Badge({
  tone = 'neutral',
  children,
  className,
}: {
  tone?: BadgeTone | undefined;
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <span className={['badge', tone === 'neutral' ? '' : `badge-${tone}`, className].filter(Boolean).join(' ')}>
      {children}
    </span>
  );
}

/** `running` is in progress, `warn` needs attention (unavailable, degraded); each maps to a --status-* role. */
export type StatusTone = 'running' | 'warn' | 'pass' | 'fail' | 'info' | 'skipped' | 'neutral';

/** Coloured dot plus label, as in "● Running" or "● Passed". The label carries the meaning. */
export function Status({
  tone,
  children,
  className,
}: {
  tone: StatusTone;
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <span className={['status', tone === 'neutral' ? '' : `status-${tone}`, className].filter(Boolean).join(' ')}>
      {children}
    </span>
  );
}
