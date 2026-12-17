import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { attemptDirectories, decide, projectAttempt } from './projection.js';
const [root, revision, destination, extra] = process.argv.slice(2);
assert(root && revision && destination && isAbsolute(root) && isAbsolute(destination) && !extra);
assert(/^[a-f0-9]{40}$/.test(revision));
const architecture = process.arch === 'x64' ? 'amd64' : process.arch;
assert(['amd64', 'arm64'].includes(architecture));
let directories: string[] = [];
try {
  directories = await attemptDirectories(root);
} catch {
  /* No comparison root: no attempt is evidence. */
}
const attempts = [];
for (const directory of directories)
  attempts.push(await projectAttempt(directory, { revision, architecture, harnessNode: process.version }));
const decision = decide(attempts);
const git = (args: string[]) =>
  execFileSync('git', args, { timeout: 10000, maxBuffer: 65536, encoding: 'utf8' }).trim();
const harnessRevision = git(['rev-parse', 'HEAD']);
assert.equal(harnessRevision, process.env.GITHUB_SHA);
const harnessDirty = git(['status', '--porcelain', '--untracked-files=all']).length > 0;
const executionSucceeded = process.env.BEETLE_TELEMETRY_EXECUTION === 'success';
const independentCleanupVerified = process.env.BEETLE_TELEMETRY_CLEANUP === 'success';
const status =
  decision.outcome === 'passed' && !harnessDirty && executionSucceeded && independentCleanupVerified
    ? 'passed'
    : 'failed';
await writeFile(
  destination,
  JSON.stringify(
    {
      format: 'beetle-telemetry-comparison',
      version: 2,
      status,
      sourceRevision: revision,
      architecture,
      harnessRevision,
      harnessDirty,
      executionSucceeded,
      independentCleanupVerified,
      decision,
      attempts: attempts.map((attempt, index) => ({
        attempt: index + 1,
        verdict: attempt.verdict,
        evidenceAvailable: attempt.facts !== null,
        facts: attempt.facts,
        failure: attempt.verdict === 'passed' && status === 'passed' ? null : attempt.failure,
      })),
    },
    null,
    2,
  ),
  { flag: 'wx', mode: 0o600 },
);
if (status !== 'passed') process.exitCode = 1;
