/** Independent cleanup: this profile's bare containers, then the shared Compose teardown. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { isAbsolute, join, resolve } from 'node:path';
import { readDeliveryJson } from '../../../delivery/files.js';
import { Docker } from '../../docker.js';
import { coldOwner } from '../cold/ownership.js';
import { record } from '../../resources/values.js';
import { bareLabel } from './bare.js';
const [output, context = 'default', extra] = process.argv.slice(2);
assert(output && isAbsolute(output) && !extra);
const owner = coldOwner(await readDeliveryJson(join(output, 'owner.json')));
const docker = new Docker(context, 2);
const ids = docker
  .run(['ps', '-aq', '--no-trunc', '--filter', `label=${bareLabel}=${owner.project}`])
  .split('\n')
  .filter(Boolean);
assert(ids.length <= 16 && ids.every((id) => /^[a-f0-9]{64}$/.test(id)));
for (const id of ids) {
  const row = record(docker.json<unknown[]>(['inspect', id])[0]);
  assert.equal(row.Id, id);
  assert.equal(record(record(row.Config).Labels)[bareLabel], owner.project);
}
if (ids.length) docker.run(['rm', '-f', ...ids]);
assert.equal(docker.run(['ps', '-aq', '--filter', `label=${bareLabel}=${owner.project}`]), '');
execFileSync(
  process.execPath,
  ['--import', 'tsx', resolve('tools/qualification/native-application/cold/cleanup.ts'), output, context],
  { timeout: 120000, maxBuffer: 65536, stdio: 'pipe' },
);
console.log(JSON.stringify({ cleanupVerified: true, bareContainersRemoved: ids.length }));
