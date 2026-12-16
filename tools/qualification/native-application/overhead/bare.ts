import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { dockerCommand, inspectContainer } from './engine.js';
import type { Limits } from './engine.js';
import type { TrialContext } from './trial.js';
import { abandon, begin, finish, sameLimits } from './trial.js';
export const bareLabel = 'dev.beetle.qualification.overhead';
export function bareName(project: string, index: number) {
  assert(/^beetle-qual-[a-f0-9]{8}$/.test(project) && Number.isInteger(index) && index >= 0 && index < 32);
  return `${project}-bare-${index}`;
}

/**
 * Stock k6 from the same engine image, with the product's limits and the image's own user,
 * running the product's exported script read from stdin. No wrapper, agent, live output or
 * collection. The script's summary file lands in a private tmpfs and is discarded.
 */
export function bareArguments(input: {
  name: string;
  project: string;
  network: string;
  image: string;
  limits: Limits;
}) {
  const { limits } = input;
  assert.equal(limits.memorySwapBytes, limits.memoryBytes);
  assert(limits.nanoCpus > 0 && limits.nanoCpus % 1_000_000 === 0);
  return [
    ...['run', '-i', '--name', input.name, '--label', `${bareLabel}=${input.project}`, '--pull', 'never'],
    ...['--network', input.network, '--user', '1000:1000', '--read-only', '--cap-drop', 'ALL'],
    ...['--security-opt', 'no-new-privileges:true', '--cpus', String(limits.nanoCpus / 1e9)],
    ...['--memory', `${limits.memoryBytes}b`, '--memory-swap', `${limits.memorySwapBytes}b`],
    ...['--pids-limit', String(limits.pids), '--workdir', '/beetle/output'],
    ...['--tmpfs', '/beetle/output:rw,noexec,nosuid,size=16m,uid=1000,gid=1000,mode=0700'],
    ...['--env', 'K6_NO_USAGE_REPORT=true', '--entrypoint', '/usr/local/bin/k6', input.image],
    ...['run', '--quiet', '--no-color', '-'],
  ];
}

async function appeared(context: TrialContext, name: string): Promise<string> {
  const deadline = performance.now() + 30000;
  while (performance.now() < deadline) {
    const facts = await inspectContainer(context.transport, name);
    if (facts) return facts.id;
    await delay(100);
  }
  throw Error('Bare engine container did not appear');
}

/** Removes one stopped bare container with force=false and confirms it is gone. */
export async function removeBare(context: { context: string }, name: string) {
  const removed = await dockerCommand({ context: context.context, args: ['rm', name], timeoutMs: 20000 });
  assert.equal(removed.code, 0, 'Bare container removal failed');
}

export async function bareTrial(context: TrialContext, input: { index: number; script: Buffer; limits: Limits }) {
  const name = bareName(context.project, input.index);
  const args = bareArguments({
    ...input,
    name,
    project: context.project,
    network: context.network,
    image: context.engineImage,
  });
  const opened = begin(context);
  try {
    const exited = dockerCommand({ context: context.context, args, stdin: input.script, timeoutMs: 120000 });
    void exited.catch(() => undefined);
    opened.sampler.add(await appeared(context, name));
    const result = await exited;
    assert.equal(result.code, 0, 'Bare k6 exited non-zero');
    const engine = await inspectContainer(context.transport, name);
    assert(engine);
    sameLimits(engine.limits, input.limits);
    const record = await finish(context, opened, { index: input.index, mode: 'bare', engine });
    await removeBare(context, name);
    return record;
  } catch (error) {
    await abandon(opened.sampler);
    throw error;
  }
}
