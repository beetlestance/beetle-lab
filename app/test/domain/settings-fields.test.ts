import { describe, expect, it } from 'vitest';
import type { InstallationPatch, ScopedOverridePatch, SettingsScope } from '@beetle/contracts/api';
import { prepareSettingsCommand } from '../../src/application/settings/index.js';
import {
  checkedSettingsFields,
  decideSettingsChange,
  resolveEffectiveSettings,
  resolveRunSettings,
} from '../../src/domain/settings/index.js';
import { SemanticError } from '../../src/domain/namespaces/index.js';
import type { SettingsRequest } from '../../src/ports/settings.js';
import { digest, scope, settingsFixture, uuid } from './fixtures.js';

const installation: SettingsScope = { kind: 'installation' };
const organization: SettingsScope = { kind: 'organization', organizationId: scope.organizationId };

function refusal(run: () => unknown): SemanticError {
  try {
    run();
  } catch (error) {
    if (error instanceof SemanticError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}
function decide(request: SettingsRequest, id: string) {
  const { chain, runtime } = settingsFixture();
  return decideSettingsChange(prepareSettingsCommand({ id, request, digest }), { chain, runtime });
}
const scoped = (patch: ScopedOverridePatch): SettingsRequest => ({
  scope,
  schemaVersion: 2,
  requestId: uuid(99),
  expectedVersion: 1,
  patch,
});
const global = (patch: InstallationPatch): SettingsRequest => ({
  scope: installation,
  schemaVersion: 2,
  requestId: uuid(99),
  expectedVersion: 1,
  patch,
});

describe('inherited settings leaves', () => {
  it('gives organization and workspace leaves the value they would get without their own override', () => {
    const { chain, runtime } = settingsFixture();
    chain.installation.values.runDefaults.budget.memoryBytes = 512;
    chain.organization!.overrides = { runDefaults: { budget: { memoryBytes: 700 } }, retention: { mode: 'manual' } };
    const org = resolveEffectiveSettings({ scope: organization, chain: { installation: chain.installation, organization: chain.organization! }, runtime });
    expect(org.runDefaults.budget.memoryBytes).toMatchObject({
      value: 700,
      source: organization,
      inherited: { value: 512, source: installation },
    });
    expect(org.retention.inherited).toEqual({ value: { mode: 'manual' }, source: installation });
    chain.workspace!.overrides = { runDefaults: { budget: { memoryBytes: 900 }, engineProfile: 'isolated' } };
    const workspace = resolveEffectiveSettings({ scope, chain, runtime });
    expect(workspace.runDefaults.budget.memoryBytes.inherited).toEqual({ value: 700, source: organization });
    expect(workspace.runDefaults.engineProfile.inherited).toEqual({ value: 'standard', source: installation });
  });

  it('has no inherited value at the installation, which has nothing above it', () => {
    const { chain, runtime } = settingsFixture();
    const result = resolveEffectiveSettings({ scope: installation, chain: { installation: chain.installation }, runtime });
    expect(result.runDefaults.budget.cpuMillis.inherited).toBeUndefined();
    expect(result.runDefaults.engineProfile.inherited).toBeUndefined();
    expect(result.retention.inherited).toBeUndefined();
  });
});

describe('settings refusal field pointers', () => {
  it('names the scoped override leaf that exceeds the per-run ceiling', () => {
    const error = refusal(() => decide(scoped({ runDefaults: { budget: { memoryBytes: 1500 } } }), uuid(12)));
    expect(error.code).toBe('invalid_value');
    expect(error.fields).toEqual([
      { path: '/overrides/runDefaults/budget/memoryBytes', code: 'range', reason: 'above_ceiling' },
    ]);
  });

  it('names both the installation default and the ceiling it no longer fits', () => {
    const { chain } = settingsFixture();
    const ceilings = { ...chain.installation.values.perRunCeilings, memoryBytes: 50 };
    const error = refusal(() => decide(global({ perRunCeilings: ceilings }), uuid(10)));
    expect(error.fields).toEqual([
      { path: '/values/runDefaults/budget/memoryBytes', code: 'range', reason: 'above_ceiling' },
      { path: '/values/perRunCeilings/memoryBytes', code: 'range', reason: 'above_ceiling' },
    ]);
  });

  it('names a per-run ceiling above the shared pool and an unsupported scoped profile', () => {
    const { chain } = settingsFixture();
    const ceilings = { ...chain.installation.values.perRunCeilings, cpuMillis: 2500 };
    expect(refusal(() => decide(global({ perRunCeilings: ceilings }), uuid(10))).fields).toEqual([
      { path: '/values/perRunCeilings/cpuMillis', code: 'range', reason: 'above_pool' },
      { path: '/values/pool/cpuMillis', code: 'range', reason: 'above_pool' },
    ]);
    expect(refusal(() => decide(scoped({ runDefaults: { engineProfile: 'gpu' } }), uuid(12))).fields).toEqual([
      { path: '/overrides/runDefaults/engineProfile', code: 'range', reason: 'unsupported_profile' },
    ]);
  });

  it('names no leaf the resource does not own, and none outside settings reads', () => {
    const { chain, runtime } = settingsFixture();
    chain.organization!.overrides = { runDefaults: { budget: { pids: 500 } } };
    expect(refusal(() => resolveEffectiveSettings({ scope, chain, runtime })).fields).toEqual([]);
    chain.organization!.overrides = {};
    const run = { engineProfile: 'standard', budget: { ...chain.installation.values.runDefaults.budget, pids: 500 } };
    expect(refusal(() => resolveRunSettings({ scope, chain, run })).fields).toEqual([]);
  });

  it('copies only the closed pointer set', () => {
    const named = [{ path: '/values/pool/storageBytes', code: 'range', reason: 'above_storage' }];
    expect(checkedSettingsFields(named)).toEqual(named);
    expect(checkedSettingsFields([{ path: '/patch/name', code: 'range', reason: 'above_storage' }])).toEqual([]);
    expect(checkedSettingsFields([{ ...named[0], reason: 'free text' }])).toEqual([]);
    expect(checkedSettingsFields([{ ...named[0], extra: 1 }])).toEqual([]);
    expect(checkedSettingsFields(Array.from({ length: 17 }, () => named[0]))).toEqual([]);
    expect(checkedSettingsFields('x')).toEqual([]);
  });
});
