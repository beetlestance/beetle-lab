import { modes } from './aggregate.js';
import type { TrialMeasure } from './aggregate.js';
/** Synthetic trials: bare walls 10 s, product walls from `productWall`, warm-ups 30 s. */
export function trials(productWall: (pair: number) => number = () => 11000): TrialMeasure[] {
  return modes.map((mode, index) => {
    const pair = Math.floor((index - 2) / 2);
    const product = mode === 'product';
    return {
      index,
      mode,
      engineWallMs: index < 2 ? 30000 : product ? productWall(pair) : 10000,
      turnaroundMs: product ? 20000 : 12000,
      engineCpuMs: product ? 1200 : 1000,
      enginePeakMemoryBytes: product ? 150e6 : 100e6,
      controlCpuMs: product ? 900 : 100,
    };
  });
}
