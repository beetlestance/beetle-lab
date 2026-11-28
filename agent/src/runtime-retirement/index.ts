import { cleanupAccess } from '../cleanup-access/index.js';
import type { CleanupLease } from '../cleanup-access/index.js';
import { encodeCanonicalJson } from '@beetle/contracts';
import { daemonResources, qualifyRetainedDaemon, removeRetained } from '../backends/docker/index.js';
import type { JournalRetirements } from '../retirement-values/index.js';
import { RetainedRuntimeError } from '../backends/docker/index.js';
import type { Operation, RetainedRuntime } from '../backends/docker/index.js';
import type { ProducerBarrier } from '../producer-retirement/index.js';
import { producerIntent, releasedRuntime, runtimeKey, ownedDaemon } from './authority.js';
import { captureWindow, checkWindow } from './window.js';
import { mintRuntimeAbsent } from './capability.js';
import { RuntimeRetirementError } from './types.js';
import type { RuntimeRetirementOptions, RuntimeAbsent, RuntimeAbsentFacts } from './types.js';
export { RuntimeRetirementError } from './types.js';
export { runtimeAbsentFacts } from './capability.js';
export type { RuntimeRetirementOptions, RuntimeAbsent, RuntimeAbsentFacts } from './types.js';
type Backend = ReturnType<RuntimeRetirementOptions['backend']>;
interface Entry {
  readonly access: CleanupLease;
  uncertain: boolean;
  readonly digest: string;
  starting: boolean;
  abort?: AbortController;
  backend?: Backend;
  active?: Promise<RuntimeAbsent>;
}
const owners = new WeakMap<JournalRetirements, RuntimeRetirement>();
/** Monotonic removed-writer authority; no create/start/force/file effects or transport-close inference. */
export class RuntimeRetirement {
  private readonly entries = new Map<string, Entry>();
  private closed = false;
  private closing: Promise<void> | undefined;
  private readonly options: RuntimeRetirementOptions;
  constructor(options: RuntimeRetirementOptions) {
    ownedDaemon(options);
    if (owners.has(options.journal.retirements)) throw new RuntimeRetirementError('capacity');
    this.options = Object.freeze({ ...options });
    owners.set(options.journal.retirements, this);
  }
  status() {
    return Object.freeze({ retained: this.entries.size, closed: this.closed });
  }
  retire(producer: ProducerBarrier, input: Operation): Promise<RuntimeAbsent> {
    if (this.closed) return Promise.reject(new RuntimeRetirementError('closed'));
    let intent: ReturnType<typeof producerIntent>;
    try {
      intent = producerIntent(this.options, producer);
      cleanupAccess(this.options.journal.retirements).assertOpen(runtimeKey(intent));
    } catch {
      return Promise.reject(new RuntimeRetirementError('conflict'));
    }
    const key = runtimeKey(intent);
    const id = encodeCanonicalJson(key, 640);
    let entry: Entry;
    try {
      entry = this.reserve(id, intent.requestDigest, key);
    } catch (error) {
      return Promise.reject(error);
    }
    if (entry.active) return entry.active;
    const owner = entry;
    owner.starting = true;
    let operation: Operation;
    try {
      operation = captureWindow(input);
    } catch (error) {
      owner.starting = false;
      if (!entry.backend) {
        this.entries.delete(id);
        owner.access.release();
      }
      return Promise.reject(error);
    }
    owner.abort = new AbortController();
    operation = Object.freeze({
      deadline: operation.deadline,
      signal: operation.signal ? AbortSignal.any([operation.signal, owner.abort.signal]) : owner.abort.signal,
    });
    const active = Promise.resolve().then(() => this.retireOriginal(producer, operation, intent, owner, id));
    owner.active = active;
    owner.starting = false;
    void active.then(
      () => {
        delete owner.active;
        delete owner.abort;
      },
      () => {
        delete owner.active;
        delete owner.abort;
        if (!owner.backend && !owner.uncertain) {
          this.entries.delete(id);
          owner.access.release();
        }
      },
    );
    return active;
  }

  private async retireOriginal(
    producer: ProducerBarrier,
    operation: Operation,
    intent: ReturnType<typeof producerIntent>,
    owner: Entry,
    id: string,
  ): Promise<RuntimeAbsent> {
    const check = () => {
      checkWindow(operation, this.closed);
      producerIntent(this.options, producer);
    };
    check();
    const runtime = await this.metadata(owner, () => releasedRuntime({ options: this.options, intent, check }));
    check();
    const daemonId = ownedDaemon(this.options);
    if (runtime?.plan) {
      owner.backend ??= this.options.backend();
      check();
      const associations = this.options.journal.runtimeAssociations;
      const result = await owner.backend.removeRetired(
        runtime.plan,
        operation,
        { runtimeId: runtime.runtimeId, daemonId },
        { read: () => associations.read(intent), commit: (observed) => associations.commit(intent, observed) },
      );
      check();
      if (result.outcome !== 'known') throw new RuntimeRetirementError('unresolved');
    } else if (runtime) await this.removeRetainedRuntime(runtime.retained, operation, daemonId, check);
    else await this.noRuntimeDaemon(operation, daemonId, check);
    check();
    const facts: RuntimeAbsentFacts = {
      intent,
      daemonId,
      runtime: runtime
        ? { kind: 'absent', runtimeId: runtime.runtimeId, specDigest: runtime.specDigest }
        : { kind: 'never_started' },
    };
    const token = mintRuntimeAbsent({
      facts,
      producer,
      journal: this.options.journal.retirements,
      open: () => !this.closed,
    });
    this.entries.delete(id);
    owner.access.release();
    return token;
  }
  private reserve(id: string, digest: string, key: ReturnType<typeof runtimeKey>): Entry {
    const entry = this.entries.get(id);
    if (entry) {
      if (entry.digest !== digest) throw new RuntimeRetirementError('conflict');
      if (entry.starting) throw new RuntimeRetirementError('capacity');
      return entry;
    }
    if (this.entries.size >= 64) throw new RuntimeRetirementError('capacity');
    const created: Entry = {
      access: cleanupAccess(this.options.journal.retirements).acquire(key),
      uncertain: false,
      digest,
      starting: false,
    };
    this.entries.set(id, created);
    return created;
  }
  /** Decision 039: an engine the catalog no longer resolves is removed by its Journal identity. */
  private async removeRetainedRuntime(
    runtime: RetainedRuntime,
    operation: Operation,
    daemonId: string,
    check: () => void,
  ): Promise<void> {
    try {
      await qualifyRetainedDaemon(this.options.transport, operation, daemonId);
      check();
      await removeRetained(this.options.transport, operation, runtime);
    } catch (error) {
      if (error instanceof RuntimeRetirementError) throw error;
      throw new RuntimeRetirementError(
        error instanceof RetainedRuntimeError && error.reason === 'conflict' ? 'conflict' : 'unresolved',
      );
    }
    check();
  }
  private async noRuntimeDaemon(operation: Operation, daemonId: string, check: () => void): Promise<void> {
    const version = await this.options.transport.request({ ...operation, method: 'GET', path: '/version' });
    check();
    const info = await this.options.transport.request({ ...operation, method: 'GET', path: '/v1.47/info' });
    check();
    if (!daemonResources(version, info, daemonId).ok) throw new RuntimeRetirementError('conflict');
  }
  private async metadata<T>(entry: Entry, issue: () => Promise<T>): Promise<T> {
    try {
      return await issue();
    } catch (error) {
      try {
        await this.options.journal.retirements.settleCarrier();
      } catch {
        entry.uncertain = true;
      }
      throw error;
    }
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    for (const entry of this.entries.values()) entry.abort?.abort();
    this.closing = Promise.resolve().then(async () => {
      await Promise.allSettled([...this.entries.values()].map((entry) => entry.active));
      if (this.entries.size) throw new RuntimeRetirementError('unresolved');
    });
    return this.closing;
  }
}

export { captureWindow, checkWindow, maximumWindowMs } from './window.js';
