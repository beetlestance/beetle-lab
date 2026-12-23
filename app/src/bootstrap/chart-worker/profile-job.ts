// The chart worker's second child (decision 084): summarizes one profile. Run as
// `node --max-old-space-size=128 profile-job.js <dir>`; it has no network, database or credential.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ProfileError, summarizeProfile } from '../../domain/profiles/index.js';
import { EXIT_LIMIT, EXIT_MALFORMED, PROFILE_DATA_FILE, PROFILE_JOB_FILE, SUMMARY_FILE } from './protocol.js';

const directory = process.argv[2];
if (!directory) process.exit(EXIT_MALFORMED);
try {
  const job = JSON.parse(await readFile(join(directory, PROFILE_JOB_FILE), 'utf8')) as { kind?: unknown };
  if (job.kind !== 'cpuProfile' && job.kind !== 'memoryProfile') throw new ProfileError('malformed');
  const summary = summarizeProfile(job.kind, await readFile(join(directory, PROFILE_DATA_FILE), 'utf8'));
  await writeFile(join(directory, SUMMARY_FILE), JSON.stringify(summary), { mode: 0o600 });
} catch (error) {
  process.exitCode = error instanceof ProfileError && error.reason === 'limit' ? EXIT_LIMIT : EXIT_MALFORMED;
}
