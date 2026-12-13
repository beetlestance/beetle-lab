/** CI-only closed report: public.ts OUTPUT_DIRECTORY EXPECTED_REVISION NEW_PUBLIC_JSON. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { readDeliveryJson } from '../../../delivery/files.js';
import { qualificationArchitecture } from '../../resources/values.js';
import { publicStoppedOutcome } from './outcome.js';
import { publicStoppedFailure } from './failure.js';

const [output, expectedRevision, destination, extra] = process.argv.slice(2);
assert(output && expectedRevision && destination && isAbsolute(output) && isAbsolute(destination) && !extra);
let raw: unknown = {};
try {
  raw = await readDeliveryJson(join(output, 'outcome-private.json'));
} catch {
  // A run interrupted before its outcome still yields a closed failed report.
}
let value: ReturnType<typeof publicStoppedOutcome> | ReturnType<typeof publicStoppedFailure>;
try {
  value = publicStoppedOutcome(raw, expectedRevision);
} catch {
  value = publicStoppedFailure(raw, expectedRevision);
}
const git = (args: string[]) =>
  execFileSync('git', args, { timeout: 10000, maxBuffer: 65536, encoding: 'utf8' }).trim();
const harnessRevision = git(['rev-parse', 'HEAD']);
assert.match(harnessRevision, /^[a-f0-9]{40}$/);
const harnessDirty = git(['status', '--porcelain', '--untracked-files=all']).length > 0;
const executionSucceeded = process.env.BEETLE_STOPPED_EXECUTION === 'success';
const independentCleanupVerified = process.env.BEETLE_STOPPED_CLEANUP === 'success';
const bound =
  harnessRevision === process.env.GITHUB_SHA &&
  value.architecture === qualificationArchitecture(process.arch, process.env.BEETLE_QUALIFICATION_ARCHITECTURE) &&
  value.harnessNode === process.version;
if (!bound || harnessDirty || !executionSucceeded || !independentCleanupVerified) value.status = 'failed';
await writeFile(
  destination,
  JSON.stringify({ ...value, harnessRevision, harnessDirty, executionSucceeded, independentCleanupVerified }, null, 2),
  { flag: 'wx', mode: 0o600 },
);
if (value.status !== 'passed') process.exitCode = 1;
