import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { checkRoots, privateStat, sameDirectory } from './identity.js';
import type { Identity, Root, Roots } from './identity.js';
import { errorCode, fail } from './errors.js';
import type { Custody } from './custody.js';
import { directoryFlags } from './native.js';

export interface Directory extends Identity {
  readonly handle: FileHandle;
}
export interface Location {
  readonly path: string;
  readonly parent: Directory;
  readonly reachable: boolean;
  readonly absentAncestor?: string;
}
export class Directories {
  private readonly opened = new Map<string, Directory>();
  constructor(
    readonly owner: Custody,
    private readonly roots: Roots,
  ) {}
  /**
   * Every pinned name still refers to its pinned directory. Each path is read once per check: the sibling
   * roots share their ancestors, and a held directory whose name still matches is the same inode, so its
   * handle cannot report anything else (the open handle keeps that inode number from being reused).
   */
  async check(): Promise<void> {
    this.owner.check();
    const seen = new Map<string, BigIntStats>();
    const lstat = async (path: string) => {
      const stat = seen.get(path) ?? (await this.owner.port.lstat(path, { bigint: true }));
      seen.set(path, stat);
      return stat;
    };
    await checkRoots({ lstat }, this.roots);
    for (const entry of this.opened.values()) {
      if (!sameDirectory(entry.stat, await lstat(entry.path))) fail('integrity');
    }
    this.owner.check();
  }
  /** Callers check before the first directory; every return here follows a check. */
  private async open(path: string): Promise<Directory> {
    const cached = this.opened.get(path);
    if (cached) {
      await this.check();
      return cached;
    }
    const stat = await this.owner.port.lstat(path, { bigint: true });
    privateStat(stat, true);
    const handle = await this.owner.open(path, directoryFlags);
    if (!sameDirectory(stat, await this.owner.port.fstat(handle))) fail('integrity');
    const entry = { path, stat, handle };
    this.opened.set(path, entry);
    await this.check();
    return entry;
  }
  async location(
    root: Root,
    input: { readonly components: readonly string[]; readonly name: string },
    create: boolean,
  ): Promise<Location> {
    await this.check();
    let parent = await this.open(root.path);
    const path = join(root.path, ...input.components, input.name);
    for (const component of input.components) {
      const child = join(parent.path, component);
      const exists = await this.exists(child);
      if (!exists && !create) return { path, parent, reachable: false, absentAncestor: child };
      if (!exists) {
        await this.reserve(0);
        try {
          await this.owner.port.mkdir(child, { mode: 0o700 });
        } catch (error) {
          if (errorCode(error) !== 'EEXIST') throw error;
        }
        await this.check();
      }
      const directory = await this.open(child);
      // Also flush existing ancestors: a restarted job cannot know which mkdir persisted.
      // `open` has just checked; one check after both flushes covers them.
      if (create) {
        await this.owner.port.sync(directory.handle);
        await this.owner.port.sync(parent.handle);
        await this.check();
      }
      parent = directory;
    }
    return { path, parent, reachable: true };
  }
  private async exists(path: string): Promise<boolean> {
    try {
      await this.owner.port.lstat(path, { bigint: true });
      return true;
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return false;
      throw error;
    }
  }
  async sync(directory: Directory): Promise<void> {
    await this.check();
    await this.owner.port.sync(directory.handle);
    await this.check();
  }
  async reserve(bytes: number): Promise<void> {
    const reserve = this.owner.context.freeSpaceReserveBytes;
    if (!Number.isSafeInteger(reserve) || reserve < 0 || !Number.isSafeInteger(bytes) || bytes < 0)
      fail('invalid_input');
    await this.check();
    const stat = await this.owner.port.statfs(this.roots.stage.path, { bigint: true });
    // Block counts are in fragment units; FUSE mounts report a far larger preferred block size.
    const unit = stat.frsize > 0n ? stat.frsize : stat.bsize;
    if (stat.bavail < 0n || unit <= 0n || stat.bavail * unit < BigInt(reserve) + BigInt(bytes))
      fail('capacity_unavailable');
    await this.check();
  }
}
