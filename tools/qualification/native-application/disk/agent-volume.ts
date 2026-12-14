import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, chown, lstat, mkdir, open, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const host = (command: string, args: string[]) =>
  execFileSync(command, args, { encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 20 }).trim();

/**
 * The agent's own device-mapper volume (decision 042, agent side). Compose keeps all
 * installation data in one volume (decision 037), so suspending that volume would stall the
 * backend too. Here the qualification home backs the data volume through an `rbind` local
 * volume, and only `data/agent/staging`, where engine output folders and live history live, is
 * a task-owned ext4 on a `linear` device-mapper target over a sparse loop file. The Journal and
 * the backend's data stay on the runner's disk. Root and Linux only; every effect is recorded
 * in `agent-volume-owner.json` before it happens and undone by `remove()`.
 */
export class AgentVolume {
  readonly name = `beetle-agent-stall-${randomUUID().slice(0, 8)}`;
  readonly device = `/dev/mapper/${this.name}`;
  private readonly image: string;
  private readonly scratch: string;
  private loop = '';
  private created = false;
  private mountedAt: string | undefined;
  suspended = false;
  constructor(private readonly evidence: string) {
    this.image = join(evidence, 'agent-volume.img');
    this.scratch = join(evidence, 'agent-volume-mount');
  }
  private async record(): Promise<void> {
    const facts = {
      name: this.name,
      image: this.image,
      loop: this.loop,
      created: this.created,
      mountedAt: this.mountedAt,
    };
    await writeFile(join(this.evidence, 'agent-volume-owner.json'), JSON.stringify(facts), { mode: 0o600 });
  }
  /** 1 GiB sparse ext4: room for staging's 128 MiB pool beside the agent's free-space checks. */
  async create(): Promise<void> {
    await this.record();
    const file = await open(this.image, 'wx', 0o600);
    await file.truncate(1024 * 1024 * 1024);
    await file.close();
    this.loop = host('losetup', ['--find', '--show', this.image]);
    assert.match(this.loop, /^\/dev\/loop[0-9]+$/);
    await this.record();
    const sectors = host('blockdev', ['--getsz', this.loop]);
    assert.match(sectors, /^[1-9][0-9]*$/);
    host('dmsetup', ['create', this.name, '--table', `0 ${sectors} linear ${this.loop} 0`]);
    this.created = true;
    await this.record();
    host('mkfs.ext4', ['-q', '-F', this.device]);
  }
  /**
   * Moves the provisioned staging folder onto the device and mounts it in place, before the
   * agent first starts. The copy keeps the namespace marker's bytes, owner and mode and the
   * root's owner and mode: decision 029 compares those across starts, never inode numbers.
   */
  async adopt(staging: string): Promise<void> {
    const before = await lstat(staging, { bigint: true });
    assert(before.isDirectory() && !before.isSymbolicLink());
    await mkdir(this.scratch, { mode: 0o700 });
    host('mount', ['-o', 'noatime', this.device, this.scratch]);
    try {
      await rmdir(join(this.scratch, 'lost+found'));
      assert.deepEqual(await readdir(this.scratch), []);
      host('cp', ['-a', '--', `${staging}/.`, `${this.scratch}/`]);
      await chown(this.scratch, Number(before.uid), Number(before.gid));
      await chmod(this.scratch, Number(before.mode & 0o7777n));
    } finally {
      host('umount', [this.scratch]);
      await rmdir(this.scratch);
    }
    this.mountedAt = staging;
    await this.record();
    host('mount', ['-o', 'noatime', this.device, staging]);
    const after = await lstat(staging, { bigint: true });
    const parent = await lstat(dirname(staging), { bigint: true });
    assert(after.dev !== parent.dev, 'agent staging must be its own filesystem');
    assert(after.uid === before.uid && after.gid === before.gid && after.mode === before.mode);
  }
  /** The device number the agent's container must see at its staging root. */
  async dev(): Promise<number> {
    assert(this.mountedAt);
    return Number((await lstat(this.mountedAt, { bigint: true })).dev);
  }
  /**
   * Writes back everything, then suspends without flush, then drops clean page cache: the
   * agent's next read of a file written before now has to reach the suspended device.
   */
  async suspend(): Promise<void> {
    assert(this.mountedAt && !this.suspended);
    host('sync', ['-f', this.mountedAt]);
    host('dmsetup', ['suspend', '--noflush', '--nolockfs', this.name]);
    this.suspended = true;
    await writeFile('/proc/sys/vm/drop_caches', '1\n');
  }
  resume(): void {
    host('dmsetup', ['resume', this.name]);
    this.suspended = false;
  }
  /** Unmounts the host's view of staging; containers keep their own copies until they stop. */
  async unmount(): Promise<void> {
    if (this.suspended) this.resume();
    if (!this.mountedAt) return;
    host('umount', [this.mountedAt]);
    this.mountedAt = undefined;
    await this.record();
  }
  /** Resumes, unmounts and removes only what this run created. Call after Compose is down. */
  async remove(): Promise<void> {
    if (this.suspended) this.resume();
    if (this.mountedAt) {
      host('umount', [this.mountedAt]);
      this.mountedAt = undefined;
      await this.record();
    }
    if (this.created) {
      host('dmsetup', ['remove', this.name]);
      this.created = false;
      await this.record();
    }
    if (this.loop) host('losetup', ['--detach', this.loop]);
    this.loop = '';
    await rm(this.image, { force: true });
    await this.record();
  }
}
