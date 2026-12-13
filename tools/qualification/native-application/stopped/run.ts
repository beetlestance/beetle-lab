/** CI entry: run.ts BUNDLE NEW_OUTPUT [CONTEXT], against the run's preserved native images only. */
import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { candidate } from '../load/candidate.js';
import { executeStopped } from './execute.js';

const [bundlePath, output, context = 'default', extra] = process.argv.slice(2);
assert(bundlePath && output && isAbsolute(bundlePath) && isAbsolute(output) && !extra);
// Nine short runs each send about a hundred owned requests before their stop.
const { f, roles, images, identities } = await candidate(bundlePath, context, 2048);
await executeStopped(f, context, output, {
  archiveIdentities: identities,
  imageSizes: roles.map((role, index) => ({ role, bytes: images[index]!.Size })),
});
