import { constants } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProfileSummary } from '../../domain/profiles/index.js';
import type { ProfileRead, ProfileSummarizer } from '../../ports/profiles.js';
import { PROFILE_DATA_FILE, PROFILE_JOB_FILE, RESULT_FILE } from './protocol.js';
import type { WorkerResult } from './protocol.js';
import { heartbeatFresh } from './heartbeat.js';

const WAIT_MS = 20_000;
/** Profiles waiting for the worker at once; more are asked to come back. */
const PENDING = 4;
const KEPT = 32;
/** A job nobody asked for again is removed, so the spool does not keep its file. */
const STALE_MS = 600_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function sweep(spool: string): Promise<void> {
  for (const name of await readdir(spool)) {
    if (!name.startsWith('profile-')) continue;
    const found = await stat(join(spool, name)).catch(() => undefined);
    if (found && Date.now() - found.mtimeMs > STALE_MS) await rm(join(spool, name), { recursive: true, force: true });
  }
}

async function result(directory: string): Promise<WorkerResult | undefined> {
  const until = Date.now() + WAIT_MS;
  while (Date.now() < until) {
    const text = await readFile(join(directory, RESULT_FILE), 'utf8').catch(() => undefined);
    if (text !== undefined) return JSON.parse(text) as WorkerResult;
    await sleep(200);
  }
  return undefined;
}

async function submit(directory: string, kind: string, load: () => Promise<Uint8Array>): Promise<void> {
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    // Already submitted: the same content is waiting or done.
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
    throw error;
  }
  try {
    const handle = await open(join(directory, PROFILE_DATA_FILE), constants.O_WRONLY | constants.O_CREAT, 0o600);
    try {
      await handle.writeFile(await load());
    } finally {
      await handle.close();
    }
    // The job file lands last and whole: the worker starts only on a complete spool.
    await writeFile(join(directory, `${PROFILE_JOB_FILE}.tmp`), JSON.stringify({ kind }), { mode: 0o600 });
    await rename(join(directory, `${PROFILE_JOB_FILE}.tmp`), join(directory, PROFILE_JOB_FILE));
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

function read(outcome: WorkerResult): ProfileRead {
  if (outcome.ok) return { state: 'ready', summary: JSON.parse(outcome.json) as ProfileSummary };
  return { state: outcome.reason === 'limit' ? 'limit' : outcome.reason === 'malformed' ? 'malformed' : 'unavailable' };
}

/** Hands profiles to the chart worker through its spool; answers are kept by content. */
export function createProfileSummarizer(spool: string): ProfileSummarizer {
  const kept = new Map<string, ProfileRead>();
  const active = new Map<string, Promise<ProfileRead>>();
  const run = async (kind: string, key: string, load: () => Promise<Uint8Array>): Promise<ProfileRead> => {
    const directory = join(spool, `profile-${key}`);
    if (!heartbeatFresh(spool)) return { state: 'unavailable' };
    await sweep(spool);
    await submit(directory, kind, load);
    const outcome = await result(directory);
    if (!outcome) return { state: 'pending' };
    await rm(directory, { recursive: true, force: true });
    const value = read(outcome);
    if (value.state !== 'unavailable') {
      kept.set(key, value);
      if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
    }
    return value;
  };
  return {
    summarize: ({ kind, sha256, load }) => {
      const key = `${kind}-${sha256}`;
      const known = kept.get(key) ?? active.get(key);
      if (known) return Promise.resolve(known);
      if (active.size >= PENDING) return Promise.resolve({ state: 'pending' });
      const job = run(kind, key, load)
        .catch((): ProfileRead => ({ state: 'unavailable' }))
        .finally(() => active.delete(key));
      active.set(key, job);
      return job;
    },
  };
}
