import type { ReactNode } from 'react';
import type { Run } from '@beetle/contracts/api';
import { engineStopSentence, engineStopTitle } from '../engine-stop.js';
import { useEngineStop } from './useEngineStop.js';
import './engine-stop.css';

/**
 * For compact live cards whose live window went quiet (`quiet`): names the engine stop
 * and its cause once the run's events show one, otherwise renders `fallback`.
 */
export function EngineStopNotice({ run, quiet, fallback }: { run: Run; quiet: boolean; fallback: ReactNode }) {
  const stop = useEngineStop(run, quiet);
  if (!stop) return <>{fallback}</>;
  return (
    <p className="live-engine-stop" role="status">
      <strong>{engineStopTitle(stop)}.</strong> {engineStopSentence(stop)}
    </p>
  );
}
