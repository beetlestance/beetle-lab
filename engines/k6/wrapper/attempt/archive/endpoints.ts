import { EndpointRecorder } from '@beetle/contracts/k6-live';
import type { EndpointRecording } from '@beetle/contracts/k6-live';
import type { MetricWindow } from '../../../aggregation/index.js';

/** Endpoint figures of every window, also those after the per-second history is full (decision 097). */
export class EndpointCopy {
  private recorder: EndpointRecorder | undefined = new EndpointRecorder();
  /** Figures that cannot be added up end this copy, never the run: the chart then covers the kept history only. */
  add(window: MetricWindow): void {
    try {
      this.recorder?.add(window);
    } catch {
      this.recorder = undefined;
    }
  }
  recording(): EndpointRecording | undefined {
    try {
      return this.recorder?.recording();
    } catch {
      return undefined;
    }
  }
}
