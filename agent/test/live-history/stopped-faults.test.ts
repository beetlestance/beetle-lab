import { lstat, readFile, rm, truncate, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { encodeK6HistoryCheckpoint, K6_HISTORY_CHECKPOINT_NAMES } from '@beetle/contracts/k6-live';
import type { K6LiveApproval } from '@beetle/contracts/k6-live';
import type { LiveMetricArchivePrefix } from '@beetle/contracts/api';
import { readStoppedHistory } from '../../src/collection/live-history/index.js';
import { nodePorts } from '../../src/collection/output/index.js';
import type { OutputPorts } from '../../src/collection/output/index.js';
import { snapshotRootIdentity } from '../../src/collection/root/index.js';
import { historyFixture, sha } from './fixtures.js';

// Fault cases for the internal stopped checkpoint read (docs/system/contracts/active-history.md):
// every failure must return no history rather than a shorter, older or foreign prefix.
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const otherAttempt = '00000000-0000-4000-8000-000000000099';

async function fixture() {
  const f = await historyFixture(cleanups);
  const { frame, uid } = f.options;
  const approval: K6LiveApproval = {
    scope: frame.scope,
    producerEpoch: frame.producerEpoch,
    subset: frame.subset,
    targetIntervalMs: null,
  };
  const slot = (lane: 0 | 1) => join(f.directory, K6_HISTORY_CHECKPOINT_NAMES[lane]);
  const file = (lane: 'data' | 'index') => join(f.directory, f.prefix[lane].relativePath);
  const put = (lane: 0 | 1, prefix = f.prefix, signed = approval) =>
    writeFile(slot(lane), encodeK6HistoryCheckpoint(prefix, signed, sha), { mode: 0o600 });
  const root = async () => snapshotRootIdentity(f.directory, uid, await lstat(f.directory, { bigint: true }));
  const read = async (overrides: Partial<Parameters<typeof readStoppedHistory>[0]> = {}, ports = nodePorts) => {
    const operation = readStoppedHistory(
      { root: await root(), approval, maximumBytes: 8_000_000, deadline: performance.now() + 10000, ...overrides },
      ports,
    );
    let closed = false;
    cleanups.push(async () => {
      await operation.quiesced;
      if (!closed) await operation.close();
    });
    const result = await operation.result;
    await operation.quiesced;
    await operation.close();
    closed = true;
    return result;
  };
  return { ...f, approval, slot, file, put, read };
}

/** Runs `effect` once, immediately after the reader opens a descriptor for `target`. */
function afterOpen(target: string, effect: () => Promise<void>): OutputPorts {
  let fired = false;
  return {
    ...nodePorts,
    open: (async (...args: Parameters<OutputPorts['open']>) => {
      const handle = await nodePorts.open(...args);
      if (!fired && args[0] === target) {
        fired = true;
        await effect();
      }
      return handle;
    }) as OutputPorts['open'],
  };
}

it('corrupt or missing tails: returns no history when no checkpoint slot exists', async () => {
  const f = await fixture();
  expect(await f.read()).toEqual({ ok: false, reason: 'missing' });
});

it('corrupt or missing tails: returns no history when both slots hold corrupt bytes', async () => {
  const f = await fixture();
  await f.put(0);
  const good = await readFile(f.slot(0));
  const corrupt = Buffer.from(good);
  const middle = Math.floor(corrupt.length / 2);
  corrupt[middle] = corrupt[middle]! ^ 0xff;
  await writeFile(f.slot(0), corrupt, { mode: 0o600 });
  await writeFile(f.slot(1), Buffer.alloc(good.length, 0x7b), { mode: 0o600 });
  expect(await f.read()).toEqual({ ok: false, reason: 'missing' });
});

it('corrupt or missing tails: fails closed when the archive tail below the checkpoint extent is missing', async () => {
  const f = await fixture();
  await f.put(0);
  await truncate(f.file('data'), f.prefix.data.bytes - 10);
  expect(await f.read()).toEqual({ ok: false, reason: 'custody' });
});

it('corrupt or missing tails: fails closed when the referenced index file is missing', async () => {
  const f = await fixture();
  await f.put(0);
  await unlink(f.file('index'));
  expect(await f.read()).toEqual({ ok: false, reason: 'missing' });
});

it('corrupt or missing tails: fails closed when the final retained index row is corrupt', async () => {
  const f = await fixture();
  await f.put(0);
  const index = await readFile(f.file('index'));
  index[index.length - 3] = 0x30 + ((index[index.length - 3]! - 0x30 + 1) % 10);
  await writeFile(f.file('index'), index, { mode: 0o600 });
  expect(await f.read()).toEqual({ ok: false, reason: 'integrity' });
});

it('mismatched scope: an approval for another attempt reads no checkpoint', async () => {
  const f = await fixture();
  await f.put(0);
  const approval = { ...f.approval, scope: { ...f.approval.scope, attemptId: otherAttempt } };
  expect(await f.read({ approval })).toEqual({ ok: false, reason: 'missing' });
});

it('mismatched scope: a checkpoint signed for another attempt is ignored, not adopted', async () => {
  const f = await fixture();
  const foreign = { ...f.approval, scope: { ...f.approval.scope, attemptId: otherAttempt } };
  await f.put(0, { ...f.prefix, scope: foreign.scope }, foreign);
  expect(await f.read()).toEqual({ ok: false, reason: 'missing' });
});

it('mismatched scope: archive headers bound to another attempt fail integrity', async () => {
  const f = await fixture();
  const own = f.approval.scope.attemptId;
  const rebind = async (lane: 'data' | 'index') => {
    const text = (await readFile(f.file(lane), 'utf8')).replace(own, otherAttempt);
    await writeFile(f.file(lane), text, { mode: 0o600 });
    return { bytes: Buffer.byteLength(text), sha256: sha(text) };
  };
  const data = await rebind('data');
  const index = await rebind('index');
  const rebound: LiveMetricArchivePrefix = {
    ...f.prefix,
    data: { ...f.prefix.data, ...data },
    index: { ...f.prefix.index, ...index },
  };
  await f.put(0, rebound);
  expect(await f.read()).toEqual({ ok: false, reason: 'integrity' });
});

it('stop during a checkpoint write: a torn first checkpoint yields no history', async () => {
  const f = await fixture();
  await f.put(0);
  const good = await readFile(f.slot(0));
  await writeFile(f.slot(0), good.subarray(0, good.length - 12), { mode: 0o600 });
  expect(await f.read()).toEqual({ ok: false, reason: 'missing' });
});

it('stop during a checkpoint write: a slot rewritten while it is being read fails custody', async () => {
  const f = await fixture();
  await f.put(0);
  const ports = afterOpen(f.slot(0), async () => {
    await writeFile(f.slot(0), encodeK6HistoryCheckpoint({ ...f.prefix }, f.approval, sha).subarray(0, 64));
  });
  expect(await f.read({}, ports)).toEqual({ ok: false, reason: 'custody' });
});

it('deletion during a read: an archive file unlinked after open fails custody', async () => {
  const f = await fixture();
  await f.put(0);
  const ports = afterOpen(f.file('data'), () => unlink(f.file('data')));
  expect(await f.read({}, ports)).toEqual({ ok: false, reason: 'custody' });
});

it('deletion during a read: a checkpoint slot unlinked after open fails custody', async () => {
  const f = await fixture();
  await f.put(0);
  const ports = afterOpen(f.slot(0), () => unlink(f.slot(0)));
  expect(await f.read({}, ports)).toEqual({ ok: false, reason: 'custody' });
});

it('deletion during a read: removing the output root after open fails custody', async () => {
  const f = await fixture();
  await f.put(0);
  const ports = afterOpen(f.file('index'), () => rm(f.directory, { recursive: true, force: true }));
  expect(await f.read({}, ports)).toEqual({ ok: false, reason: 'custody' });
});
