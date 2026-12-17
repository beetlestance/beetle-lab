/**
 * external-s3's bound-upgrade cases (bound-upgrade.ts): the source release installed on versitygw
 * under its own prefix. The binding is the marker object's digest (written once by the source's
 * setup, never rewritten); the store holds the runs when the bucket holds at least as many
 * published objects as they have artefacts and, once the candidate serves, its installation status
 * reports the store reachable (the source release's status is read by no candidate contract here).
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Recorder } from './recorder.js';
import type { VersityServer } from './server.js';
import { boundUpgradeCases } from './bound-upgrade.js';
import type { BoundCase, Recorded } from './bound-upgrade.js';
import { storeStatus } from './runs.js';
import type { Client } from './runs.js';
import { boundSource, releaseStack } from './source-stack.js';
import { storeStack } from './stack.js';

const PREFIX = 'bound';

export async function boundS3Cases(
  images: readonly string[],
  server: VersityServer,
  record: Recorder<BoundCase>,
): Promise<void> {
  const stack = await storeStack(images, server, PREFIX);
  const overrides = [join(stack.f.root, 'target.json'), stack.hosts];
  await boundUpgradeCases(
    {
      f: stack.f,
      script: 'external-s3',
      async openSource() {
        const source = await boundSource('s3');
        const files = [source.compose, source.stores];
        return {
          ...(await releaseStack(stack.f, 'source', files, overrides, stack.settings)),
          version: source.version,
        };
      },
      compose: (...command) => stack.compose('s3', ...command),
      setup: (...args) => stack.setup('s3', ...args),
      async binding() {
        assert(await server.marker(PREFIX), 'the marker object is gone');
        return server.markerDigest(PREFIX);
      },
      holds: (client, runs, operationId) => holds(server, client, runs, operationId),
      close: (installation) => stack.close(installation),
    },
    record,
  );
}

async function holds(server: VersityServer, client: Client, runs: readonly Recorded[], operationId?: string) {
  if (operationId) assert.equal(await storeStatus(client), 'reachable', 'the candidate does not report its store');
  const objects = (await server.objects(PREFIX)).length;
  const items = runs.reduce((sum, entry) => sum + entry.items.length, 0);
  assert(objects >= items, 'the run artefacts are not objects in the bucket');
  return objects;
}
