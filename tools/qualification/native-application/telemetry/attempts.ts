/**
 * Telemetry comparison driver (decision 062): attempt 1, and one repeat only when its host
 * calibration made it inconclusive. Each attempt is a complete run.ts with its own installation,
 * output pool, target and cleanup, so every per-attempt budget stays as it was.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { readDeliveryJson } from '../../../delivery/files.js';
import { outcomeVerdict, overall, shouldRepeat, maximumAttempts } from './verdict.js';
import type { AttemptVerdict } from './verdict.js';
/** The bound the check runner gave one comparison before repeats existed. */
const attemptTimeoutMs = 600000;
/** The bound the workflow gives independent cleanup. */
const cleanupTimeoutMs = 240000;
const [bundlePath, output, context = 'default', extra] = process.argv.slice(2);
assert(bundlePath && output && isAbsolute(bundlePath) && isAbsolute(output) && !extra);
assert(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(context));
function child(script: string, args: string[], timeoutMs: number) {
  return new Promise<number | null>((done, fail) => {
    const running = spawn(process.execPath, ['--import', 'tsx', resolve(script), ...args], { stdio: 'inherit' });
    const timer = setTimeout(() => {
      running.kill('SIGTERM');
      setTimeout(() => running.kill('SIGKILL'), 100).unref();
    }, timeoutMs);
    running.once('error', (error) => {
      clearTimeout(timer);
      fail(error);
    });
    running.once('exit', (code) => {
      clearTimeout(timer);
      done(code);
    });
  });
}
async function verdictOf(directory: string, exitCode: number | null): Promise<AttemptVerdict> {
  try {
    return outcomeVerdict(await readDeliveryJson(join(directory, 'outcome-private.json')), exitCode);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'failed';
    throw error;
  }
}
const telemetry = 'tools/qualification/native-application/telemetry/';
await mkdir(output, { mode: 0o700 });
const verdicts: AttemptVerdict[] = [];
for (let attempt = 1; attempt <= maximumAttempts; attempt++) {
  const directory = join(output, 'attempt-' + attempt);
  const exitCode = await child(telemetry + 'run.ts', [bundlePath, directory, context], attemptTimeoutMs);
  const verdict = await verdictOf(directory, exitCode);
  verdicts.push(verdict);
  console.log(JSON.stringify({ kind: 'telemetry.attempt', attempt, verdict }));
  if (!shouldRepeat(verdicts)) break;
  // run.ts verified its own cleanup; the independent cleanup also runs before the repeat starts.
  const cleaned = await child(telemetry + 'cleanup.ts', [directory, context], cleanupTimeoutMs);
  assert.equal(cleaned, 0, 'Independent cleanup before the repeat failed');
}
const outcome = overall(verdicts);
console.log(JSON.stringify({ kind: 'telemetry.decision', outcome, verdicts }));
if (outcome !== 'passed') process.exitCode = 1;
