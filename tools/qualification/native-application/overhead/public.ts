/** CI-only projection of the private outcome into the closed public report. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { readDeliveryJson } from '../../../delivery/files.js';
import { failureFacts, format, publicFacts, publicStatus } from './evidence.js';
const [root, revision, destination, extra] = process.argv.slice(2);
assert(root && revision && destination && isAbsolute(root) && isAbsolute(destination) && !extra);
assert(/^[a-f0-9]{40}$/.test(revision));
const architecture = process.arch === 'x64' ? 'amd64' : process.arch;
assert(['amd64', 'arm64'].includes(architecture));
let facts: ReturnType<typeof publicFacts> | null = null;
let failure: ReturnType<typeof failureFacts> | null = null;
try {
  const raw = await readDeliveryJson(join(root, 'outcome-private.json'));
  failure = failureFacts(raw);
  facts = publicFacts(raw, { revision, architecture });
} catch {
  /* Missing, malformed or failed execution never becomes published evidence. */
}
const git = (args: string[]) =>
  execFileSync('git', args, { timeout: 10000, maxBuffer: 65536, encoding: 'utf8' }).trim();
const harnessRevision = git(['rev-parse', 'HEAD']);
assert.equal(harnessRevision, process.env.GITHUB_SHA);
const harnessDirty = git(['status', '--porcelain', '--untracked-files=all']).length > 0;
const executionSucceeded = process.env.BEETLE_OVERHEAD_EXECUTION === 'success';
const cleanupSucceeded = process.env.BEETLE_OVERHEAD_CLEANUP === 'success';
const status = publicStatus({ facts, harnessDirty, executionSucceeded, cleanupSucceeded });
await writeFile(
  destination,
  JSON.stringify(
    {
      format,
      version: 2,
      status,
      reportOnly: true,
      sourceRevision: revision,
      architecture,
      harnessRevision,
      harnessDirty,
      executionSucceeded,
      independentCleanupVerified: cleanupSucceeded,
      /** Decision 070: report-only for this release, so delivery does not wait for this job. */
      limitsNotMet: status === 'failed' ? null : facts!.overhead.verdict.notMet,
      facts: status === 'failed' ? null : facts,
      failure: status === 'failed' ? failure : null,
    },
    null,
    2,
  ),
  { flag: 'wx', mode: 0o600 },
);
/* The job log names each limit, its measured median and whether it was met; nothing private. */
console.log(JSON.stringify({ status, limits: status === 'failed' ? null : facts!.overhead.verdict.limits }));
if (status !== 'passed') process.exitCode = 1;
