import type { EndpointRecording } from '@beetle/contracts/k6-live';

export type { EndpointRecording } from '@beetle/contracts/k6-live';
export type EndpointRecordingRead =
  | { readonly state: 'ready'; readonly recording: EndpointRecording }
  /** `pending`: the chart worker has not answered yet; ask again. */
  | { readonly state: 'pending' | 'limit' | 'malformed' | 'unavailable' };

/** Reads one stored metric archive outside the API process. `sha256` names the file's content. */
export interface EndpointArchiveReader {
  read(input: { sha256: string; load: () => Promise<Uint8Array> }): Promise<EndpointRecordingRead>;
}
