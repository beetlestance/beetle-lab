import type { ProfileKind, ProfileSummary } from '../domain/profiles/index.js';

export type ProfileRead =
  | { readonly state: 'ready'; readonly summary: ProfileSummary }
  /** `pending`: the chart worker has not answered yet; ask again. */
  | { readonly state: 'pending' | 'limit' | 'malformed' | 'unavailable' };

/** Summarizes one stored profile outside the API process. `sha256` names the file's content. */
export interface ProfileSummarizer {
  summarize(input: { kind: ProfileKind; sha256: string; load: () => Promise<Uint8Array> }): Promise<ProfileRead>;
}
