import type { EngineResult } from '../generated/types.js';
import { historyShareBytes } from './estimate.js';

export interface OutputFilled {
  readonly part: 'chart_history';
  readonly shareBytes: number;
  readonly outputBytes: number;
}
interface LimitedRun {
  readonly budget: { readonly outputBytes: number };
  readonly recordings?: { readonly addedOutputBytes: number };
}

const stoppedForOutput = (execution: EngineResult['execution']): boolean =>
  'reason' in execution && execution.reason === 'output_limit';

/**
 * Which part of the output limit stopped a run, where the result shows it. Only a run recorded before decision 092
 * stopped when chart history filled its share: the engine dropped that archive and kept the run's other files.
 * Other output stops keep no result.
 */
export function outputFilled(run: LimitedRun, result: EngineResult | null): OutputFilled | null {
  if (!result || !stoppedForOutput(result.execution)) return null;
  const kinds: readonly string[] = result.artifacts.map((artifact) => artifact.kind);
  if (kinds.includes('metric-windows') || !kinds.includes('numeric-final')) return null;
  const outputBytes = run.budget.outputBytes - (run.recordings?.addedOutputBytes ?? 0);
  const sampled = kinds.some((kind) => kind.startsWith('target-'));
  return { part: 'chart_history', shareBytes: historyShareBytes(outputBytes, sampled), outputBytes };
}
