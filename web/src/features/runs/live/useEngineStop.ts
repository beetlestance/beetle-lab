import type { Run } from '@beetle/contracts/api';
import { engineStop } from '../engine-stop.js';
import type { EngineStop } from '../engine-stop.js';
import { useTimeline } from '../timeline/useTimeline.js';

/**
 * Reads the run's events only while live figures are quiet (`quiet`), and reports an
 * engine stop once the events show one: a sampled peak at the memory budget, or the
 * agent's exit record. Shared by the live view and the Overview live card.
 */
export function useEngineStop(run: Run, quiet: boolean): EngineStop | null {
  const timeline = useTimeline(run, false, quiet && run.state === 'active');
  return quiet ? engineStop(run, timeline.data, true) : null;
}
