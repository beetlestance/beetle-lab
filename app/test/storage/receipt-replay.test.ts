import { expect, it } from 'vitest';
import type { Metadata } from '../../src/adapters/outbound/sqlite/index.js';
import { command, requestId, scope, seed, settingsCommand, storageFixture, uuid } from './fixture.js';
import { rawConnection } from './raw-connection-fixture.js';
import { append, createSuite, suiteCommand } from './suites-fixture.js';
import { createInput } from './inputs-fixture.js';
import { runCommand, runOptions } from './runs-fixture.js';

const f = storageFixture();
type Replay = { readonly requestId: string; readonly send: (metadata: Metadata) => Promise<unknown> };

/** One receipt per public mutation family, each replayable with its exact command. */
async function receipts(metadata: Metadata): Promise<{ replays: Replay[]; replies: unknown[] }> {
  await seed(metadata);
  const folder = command({
    kind: 'createFolder',
    id: uuid(4),
    request: { requestId: requestId(), scope, name: 'Replay', parentFolderId: uuid(3) },
  });
  const target = await metadata.getSettings(scope);
  const settings = settingsCommand(target.id, {
    scope,
    schemaVersion: 2,
    requestId: requestId(),
    expectedVersion: 1,
    patch: { retention: { mode: 'manual' } },
  });
  const suite = suiteCommand({
    kind: 'createSuite',
    id: uuid(49),
    request: { scope, requestId: requestId(), name: 'Replay' },
  });
  const input = createInput();
  const replays: Replay[] = [
    { requestId: folder.request.requestId, send: (m) => m.namespaces.execute(folder) },
    { requestId: settings.request.requestId, send: (m) => m.settings.execute(settings) },
    { requestId: suite.request.requestId, send: (m) => m.suites.execute(suite) },
    { requestId: input.request.requestId, send: (m) => m.inputs.control(input) },
  ];
  const replies = [];
  for (const replay of replays) replies.push(await replay.send(metadata));
  const revision = await append(metadata, await createSuite(metadata));
  const run = runCommand(revision.id);
  replays.push({ requestId: run.request.requestId, send: (m) => m.runs.execute(run) });
  replies.push(await metadata.runs.execute(run));
  return { replays, replies };
}

/** `unavailable` fails the whole worker, so each refused replay gets its own handle. */
async function refused(path: string, replays: readonly Replay[]): Promise<void> {
  for (const replay of replays) {
    const metadata = await f.open(path, runOptions());
    await expect(replay.send(metadata)).rejects.toMatchObject({ code: 'unavailable' });
    await metadata.abort();
    f.handles.delete(metadata);
  }
}

function tamper(
  path: string,
  edit: (update: (id: string, json: string) => void, read: (id: string) => string) => void,
) {
  const db = rawConnection(path);
  try {
    edit(
      (id, json) => db.prepare('UPDATE receipts SET result_json=? WHERE request_id=?').run(json, id.toLowerCase()),
      (id) =>
        String(db.prepare('SELECT result_json FROM receipts WHERE request_id=?').get(id.toLowerCase())?.result_json),
    );
  } finally {
    db.close();
  }
}

it('replays each stored receipt only as its own operation reply', async () => {
  const path = f.path();
  let metadata = await f.open(path, runOptions());
  const { replays, replies } = await receipts(metadata);
  await f.close(metadata);
  metadata = await f.open(path, runOptions());
  for (const [index, replay] of replays.entries()) expect(await replay.send(metadata)).toEqual(replies[index]);
  await f.close(metadata);
  // Every reply is valid JSON of a valid stored reply, but for a different operation.
  tamper(path, (update) =>
    replays.forEach((replay, index) => update(replay.requestId, JSON.stringify(replies[(index + 1) % replies.length]))),
  );
  await refused(path, replays);
});

it.each([
  ['unparseable JSON', () => '{"id":'],
  ['an array', () => '[]'],
  ['another scope', (json: string) => json.replaceAll(uuid(2), uuid(12))],
  ['an extra field', (json: string) => JSON.stringify({ ...(JSON.parse(json) as object), privateCanary: true })],
])('refuses a stored receipt holding %s', async (_name, corrupt) => {
  const path = f.path();
  const metadata = await f.open(path, runOptions());
  const { replays } = await receipts(metadata);
  await f.close(metadata);
  tamper(path, (update, read) =>
    replays.forEach((replay) => update(replay.requestId, corrupt(read(replay.requestId)))),
  );
  await refused(path, replays);
});
