// Settings fixtures: installation, organization and workspace levels with the values the
// Penpot boards show, plus the retention preview and progress of the "Checkout" workspace.
import type { Api, Call, Json } from '../harness.js';
import { NOW } from '../harness.js';
import { fixture, ids, organization, signedIn } from './index.js';

const GB = 1_000_000_000;
const MIN = 60_000;

type Dict = Record<string, Json>;
const installation: Json = { kind: 'installation' };
const organizationSource: Json = { kind: 'organization', organizationId: ids.organization };
const workspaceSource: Json = { kind: 'workspace', organizationId: ids.organization, workspaceId: ids.workspace };
const budget = (timeoutMs: number, memoryBytes: number, cpuMillis: number, pids: number, outputBytes: number) => ({
  cpuMillis,
  memoryBytes,
  pids,
  timeoutMs,
  outputBytes,
});

/** Allowed ranges per budget leaf: the timeout may be at most 120 minutes, as the field-state board says. */
const ranges = {
  cpuMillis: { minimum: 1, maximum: 8000 },
  memoryBytes: { minimum: 1, maximum: 32 * GB },
  pids: { minimum: 1, maximum: 4096 },
  timeoutMs: { minimum: MIN, maximum: 120 * MIN },
  outputBytes: { minimum: 1, maximum: 20 * GB },
} as const;
type Leaf = keyof typeof ranges;
const leaves = Object.keys(ranges) as Leaf[];

/** Effective budget: each leaf with its value and where it comes from. */
function effective(values: Record<Leaf, number>, sources: Partial<Record<Leaf, Json>> = {}): Json {
  const base = fixture<Dict>('installation-settings').effective as { runDefaults: Dict };
  const budgetLeaves = Object.fromEntries(
    leaves.map((leaf) => [
      leaf,
      { value: values[leaf], source: sources[leaf] ?? installation, allowedRange: ranges[leaf] },
    ]),
  );
  return { ...base, runDefaults: { ...base.runDefaults, budget: budgetLeaves } };
}

const installationBudget = budget(60 * MIN, 8 * GB, 2000, 512, 2 * GB);

/** `/settings`: installation level, as the Installation board shows it. */
export function installationSettings(over: Dict = {}): Json {
  const base = fixture<Dict>('installation-settings');
  const values = base.values as Dict;
  return {
    ...base,
    effective: effective(installationBudget),
    values: {
      ...values,
      pool: {
        cpuMillis: 8000,
        memoryBytes: 16 * GB,
        pids: 4096,
        outputBytes: 20 * GB,
        concurrency: 2,
        storageBytes: 200 * GB,
        freeSpaceReserveBytes: 10 * GB,
      },
      perRunCeilings: budget(120 * MIN, 32 * GB, 8000, 4096, 20 * GB),
      runDefaults: { engineProfile: 'k6-local', budget: installationBudget },
      administratorName: 'Meera',
    },
    ...over,
  };
}

/** Host figures the Capacity board reports: 10 CPUs, 32 GB memory, 412 GB free disk. */
export function hostStatus(): Json {
  const base = fixture<Dict>('installation-status');
  const host = base.host as Dict;
  const disk = base.disk as Dict;
  return {
    ...base,
    generatedAt: NOW,
    host: {
      ...host,
      cpuCores: { status: 'measured', value: 10 },
      memoryTotalBytes: { status: 'measured', value: 32 * GB },
    },
    disk: { ...disk, backendFreeBytes: { status: 'measured', value: 412 * GB } },
  };
}

/** Organization level: memory is set here, everything else comes from the installation. */
export function organizationSettings(over: Dict = {}): Json {
  const base = fixture<Dict>('organization-settings');
  return {
    ...base,
    effective: effective({ ...installationBudget, memoryBytes: 4 * GB }, { memoryBytes: organizationSource }),
    overrides: { runDefaults: { budget: { memoryBytes: 4 * GB } } },
    ...over,
  };
}

/** Workspace level: longest run, processes and output are set here; memory comes from the organization. */
export function workspaceSettings(over: Dict = {}): Json {
  const base = fixture<Dict>('workspace-settings');
  const ws = workspaceSource;
  const org = organizationSource;
  const values = budget(30 * MIN, 4 * GB, 2000, 256, 2 * GB);
  const sources = { timeoutMs: ws, memoryBytes: org, pids: ws, outputBytes: ws };
  const retention = { value: { mode: 'enabled', ageDays: 90 }, source: org };
  const eff = effective(values, sources) as { runDefaults: Dict };
  return {
    ...base,
    effective: { ...eff, retention },
    overrides: { runDefaults: { budget: { timeoutMs: 30 * MIN, pids: 256, outputBytes: 2 * GB } } },
    ...over,
  };
}

/** Handlers for every settings read the three levels and the shell make. */
export function settingsApi(api: Api, version = 1): Api {
  return signedIn(api)
    .on('getOrganizationOverview', organizationOverviewStub())
    .on('getInstallationSettings', installationSettings({ version }))
    .on('getOrganizationSettings', organizationSettings({ version }))
    .on('getWorkspaceSettings', workspaceSettings({ version }))
    .on('getInstallationStatus', hostStatus());
}

const HOUR = 3_600_000;
function organizationOverviewStub(): Json {
  const overview = fixture<Dict>('organization-overview');
  const end = Date.parse(NOW);
  const activity = (overview.activity as { from: string; to: string }[]).map((bucket, index, all) => ({
    ...bucket,
    from: new Date(end - (all.length - index) * HOUR).toISOString(),
    to: new Date(end - (all.length - index - 1) * HOUR).toISOString(),
  }));
  return { ...overview, generatedAt: NOW, windowStart: new Date(end - 24 * HOUR).toISOString(), activity };
}

export const paths = {
  installation: '/settings',
  capacity: '/settings',
  upgrade: '/settings?view=upgrade',
  organization: `/organizations/${ids.organization}/settings`,
  workspace: `/organizations/${ids.organization}/workspaces/${ids.workspace}/settings`,
} as const;

/** Upgrade status for each state the Upgrade view can show; `blocked*` lack space for the backup. */
export function upgradeStatus(
  state: 'open' | 'fenced' | 'draining' | 'drain' | 'drained' | 'activated' | 'blocked' | 'blocked-open',
): Json {
  const base = fixture<Dict>('upgrade-status');
  const release = { name: '2.4.0', metadataSchema: 42 };
  if (state === 'fenced' || state === 'activated') return { ...base, generatedAt: NOW, release, phase: state };
  const lowSpace = { atLeastBytes: 64_000_000_000, freeBytes: { status: 'measured', value: 21_500_000_000 } };
  if (state === 'blocked') {
    const unfinished = { runs: 0, exports: 0, uploads: 3, removals: 0 };
    return { ...base, generatedAt: NOW, release, phase: 'draining', unfinished, backup: lowSpace };
  }
  if (state === 'blocked-open') {
    const unfinished = { runs: 0, exports: 0, uploads: 0, removals: 0 };
    return { ...base, generatedAt: NOW, release, phase: 'open', operationId: null, unfinished, backup: lowSpace };
  }
  if (state === 'drain' || state === 'drained') {
    const work =
      state === 'drain'
        ? { runs: 2, exports: 1, uploads: 0, removals: 0 }
        : { runs: 0, exports: 0, uploads: 0, removals: 0 };
    return { ...base, generatedAt: NOW, release, phase: 'draining', unfinished: work };
  }
  const unfinished =
    state === 'draining'
      ? { runs: 1, exports: 1, uploads: 1, removals: 0 }
      : { runs: 0, exports: 0, uploads: 0, removals: 0 };
  return { ...base, generatedAt: NOW, release, phase: 'open', operationId: null, unfinished };
}

/** Uploads in Checkout while draining: three never finished (staging), one published. */
export function stagingUploads(): Json {
  const base = fixture<Dict>('input');
  const scope = { kind: 'workspace', organizationId: ids.organization, workspaceId: ids.workspace };
  const upload = (n: number, name: string, bytes: number, offset: number, state = 'staging') => ({
    ...base,
    id: `00000000-0000-4000-8000-0000000003${String(n).padStart(2, '0')}`,
    scope,
    name,
    bytes,
    offset,
    state,
    version: 3,
  });
  return {
    scope,
    items: [
      upload(1, 'orders-2026-11.csv', 6_400_000, 2_100_000),
      upload(2, 'customers.csv', 3_200_000, 0),
      upload(3, 'sku-catalog.json', 1_800_000, 1_350_000),
      upload(4, 'regions.csv', 900_000, 900_000, 'published'),
    ],
    nextCursor: null,
  };
}

const workspaceNames = ['Checkout', 'Payments', 'Search', 'Catalog', 'Accounts', 'Shipping'] as const;
const workspaceId = (n: number) => (n === 0 ? ids.workspace : `00000000-0000-4000-8000-00000000040${n}`);
const fileNames = ['orders', 'customers', 'sku-catalog', 'sessions', 'carts', 'prices', 'stock'] as const;

/**
 * A long drain: `uploads` staging uploads spread over `spaces` workspaces, plus runs,
 * exports and removals, so the reasons list and the per-upload list both overflow.
 */
export function longDrain(api: Api, uploads: number, spaces: number, work = { runs: 4, exports: 2, removals: 3 }): Api {
  const base = fixture<Dict>('input');
  const perSpace = (n: number) => Array.from({ length: uploads }, (_, i) => i).filter((i) => i % spaces === n);
  const status = upgradeStatus('blocked') as Dict;
  const roomy = { atLeastBytes: 6_400_000_000, freeBytes: { status: 'measured', value: 210_000_000_000 } };
  return api
    .on('getUpgradeStatus', { ...status, unfinished: { ...work, uploads }, backup: roomy })
    .on('listWorkspaces', {
      scope: { kind: 'organization', organizationId: ids.organization },
      items: workspaceNames
        .slice(0, spaces)
        .map((name, n) => ({ ...fixture<Dict>('workspace'), id: workspaceId(n), name })),
      nextCursor: null,
    })
    .on('listInputs', (call: Call) => {
      const n = Math.max(
        0,
        workspaceNames.findIndex((_, i) => workspaceId(i) === call.params.workspaceId),
      );
      const scope = { kind: 'workspace', organizationId: organization.id, workspaceId: workspaceId(n) };
      const items = perSpace(n).map((i) => ({
        ...base,
        id: `00000000-0000-4000-8000-0000000005${String(i).padStart(2, '0')}`,
        scope,
        name: `${fileNames[i % fileNames.length]}-${String(i + 1).padStart(2, '0')}.csv`,
        bytes: 2_000_000 + i * 150_000,
        offset: (i * 97_000) % 2_000_000,
        state: 'staging',
        version: 2,
      }));
      return { scope, items, nextCursor: null };
    });
}

const minutesBefore = (minutes: number) => new Date(Date.parse(NOW) - minutes * 60_000).toISOString();

/**
 * The host's record of the last operation, by outcome: awaiting activation (health passed),
 * rolled back after a failed health check or by the administrator, or needing recovery.
 */
export function hostRecordStatus(
  outcome: 'awaiting' | 'activated' | 'rolled-back' | 'rolled-back-admin' | 'rolled-back-history' | 'recovery',
): Json {
  const base = fixture<Dict>('upgrade-status');
  const release = { name: '2.4.0', metadataSchema: 42 };
  const passed = {
    result: 'passed',
    checkedAt: minutesBefore(14),
    elapsedMs: 14_250,
    backend: 'passed',
    capabilities: 'passed',
    protocol: 'passed',
    authority: 'passed',
  };
  const record = { ...(base.host as Dict), from: '2.3.0', to: '2.4.0', health: passed, recordedAt: minutesBefore(13) };
  const open = {
    ...base,
    generatedAt: NOW,
    phase: 'open',
    operationId: null,
    unfinished: { runs: 0, exports: 0, uploads: 0, removals: 0 },
  };
  if (outcome === 'awaiting') return { ...base, generatedAt: NOW, release, phase: 'fenced', host: record };
  if (outcome === 'activated') return { ...base, generatedAt: NOW, release, phase: 'activated', host: record };
  if (outcome === 'rolled-back-admin')
    return {
      ...open,
      release: { ...release, name: '2.3.0' },
      host: { ...record, state: 'rolled_back', cause: 'administrator' },
    };
  if (outcome === 'rolled-back-history')
    return {
      ...open,
      release: { ...release, name: '2.3.0' },
      host: {
        ...record,
        state: 'rolled_back',
        cause: 'administrator',
        history: [
          { state: 'rolling_back', cause: 'capabilities_unavailable', failedStep: 'health' },
          { state: 'recovery_required', cause: 'restore_mismatch', failedStep: 'rollback' },
        ],
      },
    };
  if (outcome === 'rolled-back') {
    const failed = {
      ...passed,
      result: 'failed',
      elapsedMs: 120_000,
      capabilities: 'failed',
      protocol: 'not_checked',
      authority: 'not_checked',
    };
    return {
      ...open,
      release: { ...release, name: '2.3.0' },
      host: { ...record, state: 'rolled_back', cause: 'capabilities_unavailable', health: failed },
    };
  }
  return {
    ...open,
    release: { ...release, name: '2.3.0' },
    host: { ...record, state: 'recovery_required', failedStep: 'rollback', cause: 'restore_mismatch' },
  };
}
