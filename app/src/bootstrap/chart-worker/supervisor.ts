import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile, rename, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CHILD_HEAP_MB,
  ENDPOINT_FILE,
  ENDPOINT_JOB_FILE,
  EXIT_MALFORMED,
  HEARTBEAT_FILE,
  HISTORY_FILE,
  JOB_DEADLINE_MS,
  JOB_FILE,
  PROFILE_DEADLINE_MS,
  PROFILE_HEAP_MB,
  PROFILE_JOB_FILE,
  RESULT_FILE,
  SUMMARY_FILE,
} from './protocol.js';
import type { WorkerResult } from './protocol.js';

const hex = (text: string) => createHash('sha256').update(text).digest('hex');
/** Raising a process's own badness is allowed to its owner; the kernel then kills the child first. */
async function prefer(pid: number | undefined): Promise<void> {
  if (pid === undefined) return;
  await writeFile(`/proc/${pid}/oom_score_adj`, '1000').catch(() => undefined);
}

/** A job's kind: its file, its child and the file the child writes. */
export interface JobKind {
  readonly jobFile: string;
  readonly child: string;
  readonly output: string;
  readonly heapMb: number;
  readonly deadlineMs: number;
}
export function jobKinds(history: string, profile: string, endpoints: string): readonly JobKind[] {
  return [
    { jobFile: JOB_FILE, child: history, output: HISTORY_FILE, heapMb: CHILD_HEAP_MB, deadlineMs: JOB_DEADLINE_MS },
    {
      jobFile: PROFILE_JOB_FILE,
      child: profile,
      output: SUMMARY_FILE,
      heapMb: PROFILE_HEAP_MB,
      deadlineMs: PROFILE_DEADLINE_MS,
    },
    {
      jobFile: ENDPOINT_JOB_FILE,
      child: endpoints,
      output: ENDPOINT_FILE,
      heapMb: CHILD_HEAP_MB,
      deadlineMs: PROFILE_DEADLINE_MS,
    },
  ];
}

/** One child, one deadline: the worker's whole job. */
export async function runJob(directory: string, kind: JobKind): Promise<WorkerResult> {
  const { child, heapMb, deadlineMs, output } = kind;
  const process = spawn(globalThis.process.execPath, [`--max-old-space-size=${heapMb}`, child, directory], {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {},
  });
  await prefer(process.pid);
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    process.once('error', () => resolve({ code: EXIT_MALFORMED, signal: null }));
    process.once('exit', (code, signal) => resolve({ code, signal }));
  });
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    process.kill('SIGKILL');
  }, deadlineMs);
  const { code, signal } = await exit;
  clearTimeout(timer);
  if (late) return { ok: false, reason: 'timeout' };
  if (signal !== null) return { ok: false, reason: 'limit' };
  if (code === 0) {
    const json = await readFile(join(directory, output), 'utf8').catch(() => undefined);
    return json ? { ok: true, json, digest: hex(json) } : { ok: false, reason: 'malformed' };
  }
  return { ok: false, reason: code === 137 || code === 139 || code === 4 ? 'limit' : 'malformed' };
}

async function pending(root: string, kinds: readonly JobKind[]) {
  const found: { name: string; at: number; kind: JobKind }[] = [];
  for (const name of await readdir(root)) {
    if (name.startsWith('.')) continue;
    const directory = join(root, name);
    const names: string[] = await readdir(directory).catch(() => [] as string[]);
    const kind = kinds.find((item) => names.includes(item.jobFile));
    if (!kind || names.includes(RESULT_FILE)) continue;
    found.push({ name, kind, at: (await stat(join(directory, kind.jobFile))).mtimeMs });
  }
  return found.sort((a, b) => a.at - b.at);
}

/** Polls the spool, runs one job at a time, writes each result beside its job, and beats a heartbeat. */
export function superviseSpool(root: string, kinds: readonly JobKind[], intervalMs = 500): { close(): Promise<void> } {
  let stopped = false;
  let turn: Promise<void> = Promise.resolve();
  const beat = () =>
    utimes(join(root, HEARTBEAT_FILE), new Date(), new Date()).catch(() => writeFile(join(root, HEARTBEAT_FILE), ''));
  const work = async () => {
    await beat();
    for (const { name, kind } of await pending(root, kinds)) {
      if (stopped) return;
      const directory = join(root, name);
      const result = await runJob(directory, kind);
      const temporary = join(directory, `${RESULT_FILE}.tmp`);
      await writeFile(temporary, JSON.stringify(result), { mode: 0o600 });
      await rename(temporary, join(directory, RESULT_FILE));
    }
  };
  const timer = setInterval(() => {
    turn = turn.then(work).catch(() => undefined);
  }, intervalMs);
  return {
    close: async () => {
      stopped = true;
      clearInterval(timer);
      await turn;
    },
  };
}
