/**
 * Manual entry for already available local images (never built or pulled here):
 * local.ts FRONTEND BACKEND AGENT INSTALLER ENGINE EXPORT NEW_OUTPUT [CONTEXT].
 * Its private outcome is local evidence only; public.ts accepts CI execution alone.
 */
import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { fixture } from '../compose/fixture.js';
import { executeStopped } from './execute.js';

const argv = process.argv.slice(2);
assert(argv.length === 7 || argv.length === 8);
const [output] = argv.splice(6, 1);
assert(output && isAbsolute(output));
const f = await fixture(argv, 2048);
await executeStopped(f, argv[6] ?? 'default', output, {});
