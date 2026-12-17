import assert from 'node:assert/strict';
import type { Fixture } from '../compose/fixture.js';

/** The burner exits on its own after this, even if the harness dies before removing it. */
export const BURNER_LIFETIME_MS = 180_000;
const MAXIMUM_CPUS = 256;

/**
 * Spinning worker threads, one per burned CPU; the main thread only holds the exit timer.
 * Busy loops allocate nothing, so the 64 MiB memory limit is never approached.
 */
const program =
  "const{Worker}=require('node:worker_threads');const n=Number(process.argv[1]),ms=Number(process.argv[2]);if(!Number.isSafeInteger(n)||n<1||n>128||!Number.isSafeInteger(ms)||ms<1000||ms>600000)process.exit(3);for(let i=0;i<n;i++)new Worker('for(;;){}',{eval:true});setTimeout(()=>process.exit(0),ms);";

/**
 * Half the daemon's CPUs, at least one: 50% busy or more against the sensor's 25% threshold,
 * while the other half stays free for the control plane and the agent's own sampling.
 */
export function burnedCpus(daemonCpus: number): number {
  assert(Number.isSafeInteger(daemonCpus) && daemonCpus >= 1 && daemonCpus <= MAXIMUM_CPUS);
  return Math.max(1, Math.ceil(daemonCpus / 2));
}

/**
 * `docker run` arguments for a bounded CPU burner from an image already loaded (the agent
 * image, which the synthetic target also uses): no pull, no network, read-only, no
 * capabilities, CPU/memory/PID limits, and the installation's qualification label so normal
 * and independent cleanup (`Docker.cleanup`) remove it.
 */
export function burnerArguments(input: { image: string; installation: string; name: string; daemonCpus: number }) {
  assert(/^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,255}$/.test(input.image));
  assert(/^[A-Za-z0-9-]{1,64}$/.test(input.installation));
  assert(/^[a-z0-9][a-z0-9_.-]{0,62}$/.test(input.name));
  const workers = burnedCpus(input.daemonCpus);
  return {
    workers,
    argv: [
      ...['run', '--detach', '--pull', 'never', '--name', input.name, '--network', 'none'],
      ...[
        '--label',
        `dev.beetle.qualification=${input.installation}`,
        '--label',
        'dev.beetle.qualification.role=idle-burner',
      ],
      ...['--user', '1000:1000', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true'],
      ...['--cpus', String(workers), '--memory', '64m', '--memory-swap', '64m', '--pids-limit', '64'],
      ...['--entrypoint', 'node', input.image, '-e', program, String(workers), String(BURNER_LIFETIME_MS)],
    ],
  };
}

export interface Burner {
  readonly id: string;
  readonly workers: number;
  running(): boolean;
  /** Removes the burner; returns once Docker no longer lists it. Idempotent. */
  stop(): void;
}

export function startBurner(f: Fixture, installation: string): Burner {
  const name = `${f.project}-idle-burner`;
  const { workers, argv } = burnerArguments({
    image: f.images.agent!,
    installation,
    name,
    daemonCpus: f.environment.cpus ?? 0,
  });
  const id = f.docker.run(argv);
  assert.match(id, /^[a-f0-9]{64}$/);
  const listed = () => f.docker.run(['ps', '-aq', '--no-trunc', '--filter', `id=${id}`]);
  return {
    id,
    workers,
    running: () => f.docker.json<boolean>(['inspect', '--format', '{{json .State.Running}}', id]),
    stop: () => {
      if (listed() !== '') f.docker.run(['rm', '-f', id]);
      assert.equal(listed(), '');
    },
  };
}
