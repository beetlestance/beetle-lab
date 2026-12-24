import type { ProfileSummary } from '../../domain/profiles/index.js';
import type { ProfileSummarizer } from '../../ports/profiles.js';
import { PROFILE_DATA_FILE, PROFILE_JOB_FILE } from './protocol.js';
import { createSpoolJobs } from './spool-job.js';

/** Hands profiles to the chart worker through its spool; answers are kept by content. */
export function createProfileSummarizer(spool: string): ProfileSummarizer {
  const run = createSpoolJobs<ProfileSummary>({
    spool,
    prefix: 'profile',
    jobFile: PROFILE_JOB_FILE,
    dataFile: PROFILE_DATA_FILE,
    kept: 32,
  });
  return {
    summarize: async ({ kind, sha256, load }) => {
      const outcome = await run({ key: `${kind}-${sha256}`, job: { kind }, load });
      return outcome.state === 'ready' ? { state: 'ready', summary: outcome.value } : outcome;
    },
  };
}
