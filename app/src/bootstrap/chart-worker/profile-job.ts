// The chart worker's second child (decision 084): summarizes one profile. Run as
// `node --max-old-space-size=128 profile-job.js <dir>`; it has no network, database or credential.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { isGzip } from '@beetle/contracts/recordings';
import { PROFILE_LIMITS, ProfileError, summarizePprof, summarizeProfile } from '../../domain/profiles/index.js';
import type { ProfileKind } from '../../domain/profiles/index.js';
import { EXIT_LIMIT, EXIT_MALFORMED, PROFILE_DATA_FILE, PROFILE_JOB_FILE, SUMMARY_FILE } from './protocol.js';

/** A small file can unzip to gigabytes, so zlib stops at the limit. */
function unzip(data: Buffer): Buffer {
  try {
    return gunzipSync(data, { maxOutputLength: PROFILE_LIMITS.unzippedBytes });
  } catch (error) {
    const over = (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE';
    throw new ProfileError(over ? 'limit' : 'malformed');
  }
}

/** Go writes gzipped protobuf and V8 writes JSON, so the file says which it is. */
function summarize(kind: ProfileKind, data: Buffer) {
  return isGzip(data) ? summarizePprof(kind, unzip(data)) : summarizeProfile(kind, data.toString('utf8'));
}

const directory = process.argv[2];
if (!directory) process.exit(EXIT_MALFORMED);
try {
  const job = JSON.parse(await readFile(join(directory, PROFILE_JOB_FILE), 'utf8')) as { kind?: unknown };
  if (job.kind !== 'cpuProfile' && job.kind !== 'memoryProfile') throw new ProfileError('malformed');
  const summary = summarize(job.kind, await readFile(join(directory, PROFILE_DATA_FILE)));
  await writeFile(join(directory, SUMMARY_FILE), JSON.stringify(summary), { mode: 0o600 });
} catch (error) {
  process.exitCode = error instanceof ProfileError && error.reason === 'limit' ? EXIT_LIMIT : EXIT_MALFORMED;
}
