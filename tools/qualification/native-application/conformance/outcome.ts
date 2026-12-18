import assert from 'node:assert/strict';
import { record } from '../../resources/values.js';
import { images } from './values.js';
import { shortFacts } from './short.js';
import { longFacts } from './long.js';
import { publicShortOutcome } from '../load/outcome.js';
import { repeatedFacts } from '../bounded-load/public.js';
import { publicRssFacts } from '../rss/public.js';
import { poolFacts } from '../copy-release/pool-values.js';
const phases: Record<string, string> = {
  'engine-executors': 'discovery-reached',
  'engine-thresholds': 'slo',
  'engine-failures': 'transport',
  'requests-data': 'malformed-response',
  'parallel-shared': 'settlement',
  'parallel-isolated': 'settlement',
  'idle-busy-host': 'settlement',
  'long-stream': 'post-idle',
  'control-rss': 'post-idle',
  // bounded-load/run.ts ends a passing run here, after custody and copy release.
  'repeated-memory': 'memory-target',
  'repeated-memory-postgres': 'memory-target',
  // copy-release/pool-run.ts ends a passing run here, after settle, ledger and release.
  'copy-release-pool': 'pool-verdict',
};
export function publicCase(input: unknown, id: string, revision: string, architecture: 'amd64' | 'arm64') {
  assert(/^[a-f0-9]{40}$/.test(revision) && Object.hasOwn(phases, id));
  const row = record(input);
  assert.equal(row.sourceRevision ?? row.revision, revision);
  assert.equal(row.architecture, architecture);
  assert(typeof row.harnessNode === 'string' && /^v24\.[0-9]+\.[0-9]+$/.test(row.harnessNode));
  assert.equal(row.status, 'passed');
  assert.equal(row.phase, phases[id]);
  assert.equal(row.cleanupVerified, true);
  const facts =
    id === 'control-rss'
      ? { observation: publicShortOutcome(input, revision), processRss: publicRssFacts(row.results) }
      : id.startsWith('repeated-memory')
        ? repeatedFacts(row.results)
        : id === 'copy-release-pool'
          ? poolFacts(record(row.results))
          : id === 'long-stream'
            ? longFacts(row.results)
            : shortFacts(id, row.results);
  return {
    id,
    status: 'passed',
    phase: phases[id]!,
    cleanupVerified: true,
    harnessNode: row.harnessNode,
    imageIds: images(row.imageIds),
    facts,
  };
}
