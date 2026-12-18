import { createHash } from 'node:crypto';
import { ArchiveScanError, scan } from '@beetle/contracts/stopped-archive';
import type { ArchiveHost, PrefixHistory, StoppedHoldFile, StoppedHoldRoot } from '@beetle/contracts/stopped-archive';
import { liveMetricSubsetText } from '@beetle/contracts/api';
import type { LiveMetricArchivePrefix, LiveMetricSubset } from '@beetle/contracts/api';
import { nativeCustody, NativeCustodyError } from '../native-custody/index.js';
import { OutputLifetime, OutputFailure, nodePorts } from '../output/index.js';
import type { OutputPorts, OutputCollectionReason, OutputIO } from '../output/index.js';
import { PrefixFiles } from './files.js';
import { captureOptions, captureStoppedOptions } from './options.js';
import { historyHash, StoppedSlots } from './stopped-slots.js';
import type { CollectionRootIdentity } from '../root/index.js';
import type { CapturedOptions, PrefixReadOptions, StoppedPrefixReadOptions } from './options.js';
export type { PrefixReadOptions, PrefixHistory, StoppedPrefixReadOptions };
export interface PrefixRead<T = PrefixHistory> {
  readonly result: Promise<{ ok: true; value: T } | { ok: false; reason: OutputCollectionReason }>;
  readonly quiesced: Promise<void>;
  close(): Promise<void>;
}
/** The extents a stopped run left behind and the facts the agent froze them at. No record is parsed. */
export interface StoppedArchiveFacts {
  readonly producerEpoch: string;
  readonly subset: LiveMetricSubset;
  readonly prefix: LiveMetricArchivePrefix;
  readonly root: StoppedHoldRoot;
  readonly files: readonly StoppedHoldFile[];
}
/** Advisory read only; caller owns active-attempt/epoch approval before and after IO. */
export function readLiveHistory(input: PrefixReadOptions, ports: OutputPorts = nodePorts): PrefixRead {
  return runRead(
    () => captureOptions(input, ports.now()),
    async (options) => ({ options }),
    async (files, selected, owner) => {
      const host: ArchiveHost = {
        source: files,
        hasher: () => {
          const hash = createHash('sha256');
          return { update: (bytes) => void hash.update(bytes), digest: () => hash.digest('hex') };
        },
        check: () => owner.check(),
      };
      return scan(host, selected.options);
    },
    ports,
  );
}
/**
 * Caller owns the stopped producer proof and admission scope. Under the range lease this decodes the
 * two checkpoint slots, opens the chosen extents and freezes their identity; it reads no record
 * and hashes no byte, because the worker verifies the archive (decision 065).
 */
export function readStoppedArchive(
  input: StoppedPrefixReadOptions,
  ports: OutputPorts = nodePorts,
): PrefixRead<StoppedArchiveFacts> {
  return runRead(
    () => captureStoppedOptions(input, ports.now()),
    async (options, io) => {
      const slots = new StoppedSlots(options, ports, io);
      const prefix = await slots.select();
      const { scope, producerEpoch, subset } = options.approval;
      return {
        options: {
          ...options,
          prefix,
          scope,
          producerEpoch,
          subset,
          subsetDigest: historyHash(liveMetricSubsetText(subset)),
        },
        stoppedRoot: options.root,
        check: () => slots.check(),
      };
    },
    async (files, selected) => {
      const { prefix, producerEpoch, subset } = selected.options;
      const root = selected.stoppedRoot!;
      return {
        producerEpoch,
        subset,
        prefix,
        root: { directory: root.directory, uid: root.uid, device: root.device, inode: root.inode },
        files: files
          .facts()
          .map(({ lane, relativePath, bytes, stat }) => ({
            lane,
            relativePath,
            bytes,
            device: String(stat.dev),
            inode: String(stat.ino),
            size: String(stat.size),
            modifiedNs: String(stat.mtimeNs),
            changedNs: String(stat.ctimeNs),
          })),
      };
    },
    ports,
  );
}
type Selected = { options: CapturedOptions; stoppedRoot?: CollectionRootIdentity; check?: () => Promise<void> };
function scanFailure(error: unknown): unknown {
  return error instanceof ArchiveScanError ? new OutputFailure(error.reason) : error;
}
function runRead<T, O extends { directory: string; deadline: number; signal?: AbortSignal }>(
  capture: () => O,
  select: (options: O, io: OutputIO) => Promise<Selected>,
  consume: (files: PrefixFiles, selected: Selected, owner: OutputIO) => Promise<T>,
  ports: OutputPorts,
): PrefixRead<T> {
  const lease = nativeCustody.reserve('range');
  if (!lease) {
    const closed = Promise.resolve();
    return { result: Promise.resolve({ ok: false, reason: 'busy' }), quiesced: closed, close: () => closed };
  }
  const owner = new OutputLifetime<{ ok: true; value: T }>(ports, () => lease.release());
  lease.own(owner);
  let files: PrefixFiles;
  let selected: Selected;
  owner.start(
    () => {
      const options = capture();
      try {
        lease.bind(options.directory);
      } catch (error) {
        throw new OutputFailure(
          error instanceof NativeCustodyError && error.reason === 'busy' ? 'busy' : 'invalid_options',
        );
      }
      return options;
    },
    async (options) => {
      selected = await select(options, owner);
      files = new PrefixFiles(
        { ...selected.options, ...(selected.stoppedRoot ? { stoppedRoot: selected.stoppedRoot } : {}) },
        ports,
        owner,
      );
      await files.open();
      let value: T;
      try {
        value = await consume(files, selected, owner);
      } catch (error) {
        throw scanFailure(error);
      }
      await files.check();
      owner.check();
      return { ok: true, value };
    },
    async () => {
      await files.check(true);
      await selected.check?.();
    },
  );
  return owner.public;
}
