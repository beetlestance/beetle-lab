/** Independent cleanup: the collector first (it holds the control network), then each installation. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { readDeliveryJson } from '../../../delivery/files.js';
import { coldOwner } from '../cold/ownership.js';
import { removeCollectors } from './collector.js';
const [output, context = 'default', extra] = process.argv.slice(2);
assert(output && isAbsolute(output) && !extra);
let failed = false;
let collectors = 0;
for (const name of ['off', 'on']) {
  const directory = join(output, name);
  try {
    await access(join(directory, 'owner.json'));
  } catch {
    continue;
  }
  try {
    const owner = coldOwner(await readDeliveryJson(join(directory, 'owner.json')));
    collectors += await removeCollectors(context, owner.project);
    execFileSync(
      process.execPath,
      ['--import', 'tsx', resolve('tools/qualification/native-application/cold/cleanup.ts'), directory, context],
      { timeout: 120000, maxBuffer: 65536, stdio: 'pipe' },
    );
  } catch {
    failed = true;
  }
}
assert(!failed, 'Independent cleanup failed');
console.log(JSON.stringify({ cleanupVerified: true, collectorsRemoved: collectors }));
