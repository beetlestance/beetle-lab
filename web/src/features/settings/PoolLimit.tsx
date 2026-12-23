import type { ReactNode } from 'react';
import type { InstallationStatus } from '@beetle/contracts/api';
import { routes } from '../../app/routes.js';

/** The operator guide for growing an installed pool; the docs site is served beside the UI. */
export const changeCapacityHref = `${routes.docs}guides/change-capacity/`;

const gib = 1024 ** 3;
const gibibytes = (bytes: number) => {
  const value = bytes / gib;
  return value >= 100 ? Math.round(value).toLocaleString() : value.toFixed(1).replace(/\.0$/, '');
};
const cpus = (millis: number) => {
  const value = Math.round(millis / 100) / 10;
  return `${value.toLocaleString()} ${value === 1 ? 'CPU' : 'CPUs'}`;
};

/**
 * "This machine can give up to 7.6 GiB." for the pool memory and CPU rows, from the agent's
 * measured daemon limit. Information only: the adopted runtime pool is the maximum a save accepts.
 * Absent or unmeasured limits say nothing.
 */
export function poolLimitText(status: InstallationStatus | undefined, rowId: string): string | null {
  const limit = status?.pool.limit;
  if (!limit) return null;
  if (rowId === 'pool.memoryBytes' && limit.memoryBytes.status === 'measured')
    return `This machine can give up to ${gibibytes(limit.memoryBytes.value)} GiB.`;
  if (rowId === 'pool.cpuMillis' && limit.cpuMillis.status === 'measured')
    return `This machine can give up to ${cpus(limit.cpuMillis.value)}.`;
  return null;
}

/** With a live runtime pool the note points at it; an agent without one keeps the offline guide. */
export function PoolLimitNote({ text, live = false }: { text: string; live?: boolean }): ReactNode {
  if (live)
    return <p className="setting-limit">{text} Use CPU and memory for runs, below, to go past the installed pool.</p>;
  return (
    <p className="setting-limit">
      {text} Raising the pool beyond what was installed needs a <a href={changeCapacityHref}>capacity change</a>.
    </p>
  );
}
