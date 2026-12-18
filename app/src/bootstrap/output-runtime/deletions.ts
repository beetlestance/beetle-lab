import type { OutputRuntimeOptions } from '../../ports/output-runtime.js';
/** Capture private metadata capabilities before native namespace acquisition. */
export function captureDeletions(
  options: OutputRuntimeOptions,
): Pick<
  OutputRuntimeOptions,
  'deletions' | 'retirement' | 'settlement' | 'fileOnlyDeletion' | 'reclaim' | 'copyRelease' | 'setAsideClearances'
> {
  const m = options.deletions;
  const r = options.retirement;
  if (!m) return requireNoLanes(options);
  if (options.settlement && !r) throw Error('Settlement requires retirement');
  if (Boolean(options.fileOnlyDeletion) === Boolean(r)) throw Error('Explicit deletion mode required');
  const deletions = Object.freeze({
    reserveControl: m.reserveControl.bind(m),
    scan: m.scan.bind(m),
    getFile: m.getFile.bind(m),
    recordPlan: m.recordPlan.bind(m),
    recordAbsence: m.recordAbsence.bind(m),
  });
  if (!r) {
    if (options.copyRelease) throw Error('Copy release requires retirement');
    return { deletions, fileOnlyDeletion: true, ...captureReclaim(options) };
  }
  const rm = r.metadata;
  const feed = options.setAsideClearances;
  return {
    deletions,
    ...(feed ? { setAsideClearances: Object.freeze({ subscribe: feed.subscribe.bind(feed) }) } : {}),
    ...captureSettlements(options),
    ...captureReclaim(options),
    ...captureCopyRelease(options),
    retirement: Object.freeze({
      gateway: Object.freeze({ retireOutput: r.gateway.retireOutput.bind(r.gateway) }),
      metadata: Object.freeze({
        scanRetirements: rm.scanRetirements.bind(rm),
        reserveControl: rm.reserveControl.bind(rm),
        retirementRequest: rm.retirementRequest.bind(rm),
        recordCleanupAck: rm.recordCleanupAck.bind(rm),
      }),
    }),
  };
}

function requireNoLanes(options: OutputRuntimeOptions): Record<string, never> {
  const o = options;
  if (o.retirement || o.settlement || o.fileOnlyDeletion || o.reclaim || o.copyRelease)
    throw Error('Missing deletion metadata');
  return {};
}

function captureSettlements(options: OutputRuntimeOptions): Pick<OutputRuntimeOptions, 'settlement'> {
  const s = options.settlement;
  if (!s) return {};
  const m = s.metadata;
  return {
    settlement: Object.freeze({
      gateway: Object.freeze({ settleOutput: s.gateway.settleOutput.bind(s.gateway) }),
      store: Object.freeze({ settle: s.store.settle.bind(s.store), read: s.store.read.bind(s.store) }),
      metadata: Object.freeze({
        scanSettlements: m.scanSettlements.bind(m),
        reserveControl: m.reserveControl.bind(m),
        retirementRequest: m.retirementRequest.bind(m),
        cleanupAck: m.cleanupAck.bind(m),
      }),
    }),
  };
}

function captureReclaim(options: OutputRuntimeOptions): Pick<OutputRuntimeOptions, 'reclaim'> {
  const m = options.reclaim?.metadata;
  if (!m) return {};
  if (!options.settlement) throw Error('Reclamation requires settlement');
  return { reclaim: Object.freeze({ metadata: Object.freeze({ reclaimRetired: m.reclaimRetired.bind(m) }) }) };
}

function captureCopyRelease(options: OutputRuntimeOptions): Pick<OutputRuntimeOptions, 'copyRelease'> {
  const c = options.copyRelease;
  if (!c) return {};
  const m = c.metadata;
  return {
    copyRelease: Object.freeze({
      gateway: Object.freeze({ retireOutput: c.gateway.retireOutput.bind(c.gateway) }),
      metadata: Object.freeze({
        scanCopyReleases: m.scanCopyReleases.bind(m),
        copyReleaseRequest: m.copyReleaseRequest.bind(m),
        recordCopyRelease: m.recordCopyRelease.bind(m),
      }),
    }),
  };
}
