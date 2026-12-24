import type { LiveMetricHistorySample } from '@beetle/contracts/api';

/** Every endpoint of one recorded run: rows of at most 900 windows, and totals over all of them. */
export interface EndpointRecording {
  readonly windows: number;
  readonly samples: readonly Omit<LiveMetricHistorySample, 'series'>[];
  readonly totals: string;
}
export type EndpointRecordingRead =
  | { readonly state: 'ready'; readonly recording: EndpointRecording }
  /** `pending`: the chart worker has not answered yet; ask again. */
  | { readonly state: 'pending' | 'limit' | 'malformed' | 'unavailable' };

/** Reads one stored metric archive outside the API process. `sha256` names the file's content. */
export interface EndpointArchiveReader {
  read(input: { sha256: string; load: () => Promise<Uint8Array> }): Promise<EndpointRecordingRead>;
}
