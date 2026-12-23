import type {
  Budget,
  EffectiveBudget,
  EffectiveSettings,
  InstallationSettings,
  OrganizationSettings,
  RunDefaultOverrides,
  RunDefaults,
  ScopedOverrides,
  SettingsScope,
  WorkspaceSettings,
  WorkspaceScope,
} from '@beetle/contracts/api';
import { immutableSnapshot, requireRule, sameScope, sameUuid } from '../namespaces/index.js';
import { budgetKeys } from './fields.js';
import { capacityKeys, resolveCapacity } from './capacity.js';
import type { CapacityKey, OrganizationCapacity } from './capacity.js';
import type { BudgetKey, SettingsRoot } from './fields.js';
import {
  installationPaths,
  validateInstallation,
  validateInstallationPolicy,
  validateRetention,
  validateRunDefaults,
  withinPool,
} from './validation.js';
import type { RunDefaultPaths, RuntimeCeilings } from './validation.js';

export type InstallationRecord = Omit<InstallationSettings, 'effective'>;
export type OrganizationRecord = Omit<OrganizationSettings, 'effective'>;
export type WorkspaceRecord = Omit<WorkspaceSettings, 'effective'>;
export type SettingsRecord = InstallationRecord | OrganizationRecord | WorkspaceRecord;
export interface SettingsChain {
  installation: InstallationRecord;
  organization?: OrganizationRecord;
  workspace?: WorkspaceRecord;
}
type Layer = { scope: SettingsScope; overrides: ScopedOverrides };
type ResolutionSource = SettingsScope | 'suiteRevision' | 'run';

/** Internal semantic snapshot derived from API defaults; no new wire contract. */
export type RunResolution = Readonly<{
  defaults: RunDefaults;
  sources: { engineProfile: ResolutionSource; budget: Record<keyof Budget, ResolutionSource> };
}>;

function scopedLayers(scope: SettingsScope, chain: SettingsChain): Layer[] {
  requireRule(chain.installation.scope.kind === 'installation', 'not_found');
  const layers: Layer[] = [];
  if (scope.kind === 'installation') {
    requireRule(chain.organization === undefined && chain.workspace === undefined, 'not_found');
    return layers;
  }
  const organization = chain.organization;
  requireRule(
    organization !== undefined && sameUuid(organization.scope.organizationId, scope.organizationId),
    'not_found',
  );
  layers.push({ scope: organization.scope, overrides: organization.overrides });
  if (scope.kind === 'organization') {
    requireRule(chain.workspace === undefined, 'not_found');
    return layers;
  }
  const workspace = chain.workspace;
  requireRule(workspace !== undefined && sameScope(workspace.scope, scope), 'not_found');
  layers.push({ scope: workspace.scope, overrides: workspace.overrides });
  return layers;
}

/** Names refusal leaves owned by the settings resource being read or patched; others stay unnamed. */
type Owner = (source: ResolutionSource) => SettingsRoot | undefined;
const unowned: Owner = () => undefined;
function ownerOf(scope: SettingsScope): Owner {
  const root = scope.kind === 'installation' ? '/values' : '/overrides';
  return (source) => (typeof source !== 'string' && source.kind === scope.kind ? root : undefined);
}

function defaultPaths(owner: Owner, sources: RunResolution['sources']): RunDefaultPaths {
  const installation = owner({ kind: 'installation' }) !== undefined;
  const leaf = (source: ResolutionSource, rest: string) => {
    const root = owner(source);
    return root === undefined ? undefined : `${root}/runDefaults/${rest}`;
  };
  return {
    ...installationPaths(installation),
    engineProfile: leaf(sources.engineProfile, 'engineProfile'),
    budget: (key: BudgetKey) => leaf(sources.budget[key], `budget/${key}`),
  };
}

/** CPU and memory a suite or request names are refused above the limit, never silently reduced. */
function requireRequestedFits(defaults: RunDefaults, sources: RunResolution['sources'], usable: Budget): void {
  capacityKeys.forEach((key) =>
    requireRule(typeof sources.budget[key] !== 'string' || defaults.budget[key] <= usable[key], 'invalid_value'),
  );
}

function resolveDefaults(input: {
  chain: SettingsChain;
  layers: readonly { scope: ResolutionSource; overrides: RunDefaultOverrides }[];
  owner?: Owner;
}): RunResolution {
  const { chain, layers } = input;
  const values = chain.installation.values;
  const defaults = { ...values.runDefaults, budget: { ...values.runDefaults.budget } };
  const installation = chain.installation.scope;
  const sources: RunResolution['sources'] = {
    engineProfile: installation,
    budget: {
      cpuMillis: installation,
      memoryBytes: installation,
      pids: installation,
      timeoutMs: installation,
      outputBytes: installation,
    },
  };
  layers.forEach(({ scope, overrides }) => {
    if (overrides.engineProfile !== undefined) {
      defaults.engineProfile = overrides.engineProfile;
      sources.engineProfile = scope;
    }
    budgetKeys.forEach((key) => {
      const value = overrides.budget?.[key];
      if (value !== undefined) {
        defaults.budget[key] = value;
        sources.budget[key] = scope;
      }
    });
    // Invalid ancestor policy must not be hidden by a valid descendant override.
    validateRunDefaults(defaults, values, defaultPaths(input.owner ?? unowned, sources));
  });
  // A default above a lowered pool or ceiling stays stored and applies again when that is raised.
  const usable = withinPool(values.perRunCeilings, values.pool);
  requireRequestedFits(defaults, sources, usable);
  return immutableSnapshot({ defaults: { ...defaults, budget: withinPool(defaults.budget, usable) }, sources });
}

function resolveRetention(
  chain: SettingsChain,
  layers: readonly Layer[],
  owner: Owner = unowned,
): EffectiveSettings['retention'] {
  const path = (source: SettingsScope) => {
    const root = owner(source);
    return root === undefined ? undefined : `${root}/retention`;
  };
  let retention = { value: chain.installation.values.retention, source: chain.installation.scope as SettingsScope };
  validateRetention(retention.value, path(retention.source));
  layers.forEach((layer) => {
    if (layer.overrides.retention !== undefined) {
      validateRetention(layer.overrides.retention, path(layer.scope));
      retention = { value: layer.overrides.retention, source: layer.scope };
    }
  });
  return retention;
}

function settingsSource(source: ResolutionSource): SettingsScope {
  requireRule(typeof source !== 'string');
  return source;
}

function scopedDefaults(chain: SettingsChain, layers: readonly Layer[], owner: Owner): RunResolution {
  const runLayers = layers.map((layer) => ({ scope: layer.scope, overrides: layer.overrides.runDefaults ?? {} }));
  return resolveDefaults({ chain, layers: runLayers, owner });
}

/** What each leaf would be without the scope's own layer: the parent chain's resolution. */
function inheritedSettings(chain: SettingsChain, layers: readonly Layer[]) {
  if (layers.length === 0) return undefined;
  const parent = layers.slice(0, -1);
  return { defaults: scopedDefaults(chain, parent, unowned), retention: resolveRetention(chain, parent) };
}

function effectiveBudget(
  values: SettingsChain['installation']['values'],
  resolved: RunResolution,
  inherited: RunResolution | undefined,
): EffectiveBudget {
  const budget = {} as EffectiveBudget;
  const ceilings = withinPool(values.perRunCeilings, values.pool);
  budgetKeys.forEach((key) => {
    budget[key] = {
      value: resolved.defaults.budget[key],
      source: settingsSource(resolved.sources.budget[key]),
      allowedRange: { minimum: 1, maximum: ceilings[key] },
      ...(inherited && {
        inherited: { value: inherited.defaults.budget[key], source: settingsSource(inherited.sources.budget[key]) },
      }),
    };
  });
  return budget;
}

/** Effective settings for a change: the result must fit the current runtime. */
export function resolveEffectiveSettings(input: {
  scope: SettingsScope;
  chain: SettingsChain;
  runtime: RuntimeCeilings | null;
}): EffectiveSettings {
  validateInstallation(input.chain.installation.values, input.runtime, input.scope.kind === 'installation');
  return effectiveSettings(input);
}

/**
 * Effective settings for a read: stored policy only. Whether the saved values still fit
 * the agent's live capacity is a question for changes and admission, so a read never
 * waits on, or fails for, an agent observation.
 */
export function readEffectiveSettings(input: { scope: SettingsScope; chain: SettingsChain }): EffectiveSettings {
  validateInstallationPolicy(input.chain.installation.values, input.scope.kind === 'installation');
  return effectiveSettings(input);
}

function effectiveSettings(input: { scope: SettingsScope; chain: SettingsChain }): EffectiveSettings {
  const owner = ownerOf(input.scope);
  const layers = scopedLayers(input.scope, input.chain);
  const resolved = scopedDefaults(input.chain, layers, owner);
  const retention = resolveRetention(input.chain, layers, owner);
  const inherited = inheritedSettings(input.chain, layers);
  const values = input.chain.installation.values;
  const profile = inherited?.defaults;
  return immutableSnapshot({
    runDefaults: {
      engineProfile: {
        value: resolved.defaults.engineProfile,
        source: settingsSource(resolved.sources.engineProfile),
        allowedValues: values.supportedProfiles,
        ...(profile && {
          inherited: { value: profile.defaults.engineProfile, source: settingsSource(profile.sources.engineProfile) },
        }),
      },
      budget: effectiveBudget(values, resolved, profile),
    },
    retention: { ...retention, ...(inherited && { inherited: inherited.retention }) },
    capacity: effectiveCapacity(values, layers, input.scope),
  });
}

function effectiveCapacity(
  values: InstallationRecord['values'],
  layers: readonly Layer[],
  scope: SettingsScope,
): NonNullable<EffectiveSettings['capacity']> {
  const resolved = resolveCapacity(values, layers, scope.kind);
  const parent = layers.length === 0 ? undefined : resolveCapacity(values, layers.slice(0, -1));
  const leaf = (key: CapacityKey) => ({
    ...resolved[key],
    allowedRange: { minimum: 1, maximum: values.pool[key] },
    ...(parent && { inherited: parent[key] }),
  });
  return { cpuMillis: leaf('cpuMillis'), memoryBytes: leaf('memoryBytes') };
}

export function resolveRunSettings(input: {
  scope: WorkspaceScope;
  chain: SettingsChain;
  suiteRevision?: RunDefaultOverrides;
  run?: RunDefaultOverrides;
}): RunResolution {
  validateInstallationPolicy(input.chain.installation.values);
  const scoped = scopedLayers(input.scope, input.chain);
  const layers: { scope: ResolutionSource; overrides: RunDefaultOverrides }[] = scoped.map((layer) => ({
    scope: layer.scope,
    overrides: layer.overrides.runDefaults ?? {},
  }));
  // Validate scoped retention policies, but never apply retention at run levels.
  resolveRetention(input.chain, scoped);
  if (input.suiteRevision !== undefined) layers.push({ scope: 'suiteRevision', overrides: input.suiteRevision });
  if (input.run !== undefined) layers.push({ scope: 'run', overrides: input.run });
  return resolveDefaults({ ...input, layers });
}

/** The run's organisation cap (decision 036); validated like the settings view. */
export function resolveRunCapacity(input: { scope: WorkspaceScope; chain: SettingsChain }): OrganizationCapacity {
  const resolved = resolveCapacity(input.chain.installation.values, scopedLayers(input.scope, input.chain));
  return { cpuMillis: resolved.cpuMillis.value, memoryBytes: resolved.memoryBytes.value };
}
