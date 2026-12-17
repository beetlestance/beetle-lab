import { expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { configurationStatePath } from '../src/configuration.js';
import { releaseIdentity } from '../src/release.js';
import { setup } from './upgrade-fixture.js';

/**
 * Decision 043: an installation in the floor release's state upgrades to this release with
 * one prepare and one activation. The floor (2.0.2) wrote no `release`, `imageNames`,
 * upgrade control or host record, and a version 1 selector; its stores carry the floor's schemas. The store chains
 * from every older recorded schema are `app/test/storage/upgrade-chain.test.ts` and
 * `agent/test/journal/upgrade-chain.test.ts`.
 */
function rows(path: string, sql: string): unknown[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}
async function floorInstallation() {
  const e = await setup();
  const { release: _release, ...selector } = await e.selector();
  void _release;
  // The floor's selector is version 1, without `stores` (decision 044 added version 2).
  await writeFile(configurationStatePath(e.root), JSON.stringify({ ...selector, version: 1 }));
  const p = e.installed.paths;
  const files = ['config/installation.json', 'config/agent.json', 'config/backend-agent.json', 'installation.json'];
  const kept = async () => ({
    files: await Promise.all(files.map((name) => readFile(join(e.root, name), 'utf8'))),
    canary: await readFile(join(p.backendData, 'history-canary'), 'utf8'),
    settings: rows(e.metadataPath, 'SELECT kind,scope_key,version,value_json FROM settings ORDER BY kind,scope_key'),
    authority: rows(join(p.agentJournal, 'journal.sqlite'), 'SELECT authority FROM journal_authority'),
    installation: (await e.selector()).installationId as string,
  });
  return { e, kept };
}

it('upgrades an installation in the floor release’s state in one prepare, keeping its data', async () => {
  const { e, kept } = await floorInstallation();
  const before = await kept();
  e.movePins();
  const prepared = await e.run('prepare');
  expect(prepared).toMatchObject({
    status: 'awaiting_activation',
    releases: { from: null, to: releaseIdentity.release, floor: releaseIdentity.floor },
    steps: ['configuration', 'state', 'journal', 'metadata', 'health'],
  });
  const receipt = JSON.parse(await readFile(join(e.outside, 'upgrade', 'receipt.json'), 'utf8'));
  for (const [key, store] of [
    ['metadataSchema', 'metadata'],
    ['journalSchema', 'journal'],
  ] as const) {
    expect(receipt.from[key]).toBeGreaterThanOrEqual(releaseIdentity.floorSchemas[store]);
    expect(receipt.to[key]).toBe(releaseIdentity.schemas[store]);
  }
  expect(await e.run('activate')).toMatchObject({ status: 'activated' });
  expect(await kept()).toEqual(before);
  expect(await e.loaded()).toMatchObject({ agent: expect.not.stringMatching(/^$/u) });
  const selector = await e.selector();
  expect(selector).toMatchObject({ release: releaseIdentity.release, installationId: before.installation });
  expect(Object.hasOwn(selector, 'upgradeFence')).toBe(false);
  // The `state` steps moved the selector through version 2 to 3; the stores stay local and no
  // sensor policy was set, so it has neither a binding nor a policy.
  expect(selector.version).toBe(3);
  expect(Object.hasOwn(selector, 'stores')).toBe(false);
  expect(Object.hasOwn(selector, 'sensors')).toBe(false);
  expect(e.userVersion()).toBe(releaseIdentity.schemas.metadata);
});
