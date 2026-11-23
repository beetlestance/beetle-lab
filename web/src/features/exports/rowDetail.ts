import type { ExportJob, SuiteRevision } from '@beetle/contracts/api';
import { secretNames } from './prepare.js';

const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? '' : 's'}`;

/** Facts the saved revision itself records: who saved it and how many inputs it pins. */
function revisionFacts(revision: SuiteRevision): string {
  const parts: string[] = [];
  if (revision.savedBy) parts.push(`saved by ${revision.savedBy}`);
  if (revision.inputManifest.length) parts.push(count(revision.inputManifest.length, 'input'));
  return parts.join(', ');
}

/**
 * The second line of an Exports row. Job states with their own explanation say it; otherwise the
 * line names what the revision records. The API names no person for a cancellation, so none is shown.
 */
export function rowDetail(job: ExportJob, revision: SuiteRevision | undefined): string {
  if (job.state === 'queued') return 'waiting for a free slot';
  if (job.state === 'dispatching') return 'sent to an agent';
  if (job.state === 'cancelled') return 'cancelled on request';
  if (job.state === 'unknown')
    return job.reason === 'execution_lost' ? 'agent stopped mid-build' : 'outcome not confirmed';
  if (!revision) return '';
  const secrets = secretNames(revision).length;
  if (job.reason === 'unsupported_secrets' && secrets) return `uses ${count(secrets, 'secret')}`;
  return revisionFacts(revision);
}
