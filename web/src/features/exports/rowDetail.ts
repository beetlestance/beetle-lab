import type { ExportJob, SuiteRevision } from '@beetle/contracts/api';
import { secretNames } from './prepare.js';

const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? '' : 's'}`;

const cancelled = { user: 'cancelled on request', system: 'stopped by the agent', unrecorded: 'cancelled' } as const;

/** Who exported it, who saved the revision and how many inputs that revision pins. */
function revisionFacts(job: ExportJob, revision: SuiteRevision): string {
  const parts: string[] = [`exported by ${job.createdBy ?? 'Administrator'}`];
  if (revision.savedBy) parts.push(`saved by ${revision.savedBy}`);
  if (revision.inputManifest.length) parts.push(count(revision.inputManifest.length, 'input'));
  return parts.join(', ');
}

/**
 * The second line of an Exports row. Job states with their own explanation say it; otherwise the
 * line names what the revision records. A cancellation names its source (`cancelledBy`) but no person;
 * jobs cancelled before the source was recorded say only that they were cancelled.
 */
export function rowDetail(job: ExportJob, revision: SuiteRevision | undefined): string {
  if (job.state === 'queued') return 'waiting for a free slot';
  if (job.state === 'dispatching') return 'sent to an agent';
  if (job.state === 'cancelled') return cancelled[job.cancelledBy ?? 'unrecorded'];
  if (job.state === 'unknown')
    return job.reason === 'execution_lost' ? 'agent stopped mid-build' : 'outcome not confirmed';
  if (!revision) return '';
  const secrets = secretNames(revision).length;
  if (job.reason === 'unsupported_secrets' && secrets) return `uses ${count(secrets, 'secret')}`;
  return revisionFacts(job, revision);
}
