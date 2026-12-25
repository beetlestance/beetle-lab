import { useCallback, useEffect } from 'react';
import type { ComponentProps } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { SettingsScope, WorkspaceScope } from '@beetle/contracts/api';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { SegmentedFilter } from '../../components/SegmentedFilter.js';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { validId } from '../../app/routes.js';
import { RetireWorkspace } from '../namespace-deletion/Retire.js';
import { ManageOrganization } from '../organizations/Manage.js';
import { ParentRetentionControls } from '../retention/Parent.js';
import { RetentionControls } from '../retention/index.js';
import { Capacity } from './Capacity.js';
import { draftNotice } from './lowering.js';
import { useInstallationStatus } from '../engines/status.js';
import { Upgrade } from '../upgrade/index.js';
import { AccessViews } from '../access/index.js';
import { PersonalAgentsSetting, WorkspaceAgentLabel } from '../agents/index.js';
import { useAccess } from '../../app/access.js';
import { settingsRead } from './intents.js';
import type { SettingsData } from './intents.js';
import type { DraftValue, RowFacts } from './model.js';
import { budgetRows, capacityRows, installationRows, profileRow, retentionRow } from './model.js';
import { conflictLines, useLatestSettings } from './conflict.js';
import { allRows, buildPatch } from './patch.js';
import { refusalSummary, refusedRows, refusedRowText } from './refusal.js';
import { SettingRow } from './Row.js';
import { ChangedElsewhere, refusedText, SaveBar, SaveFailure } from './SaveBar.js';
import { SettingsScopeChooser, useSettingsChoice } from './ScopeChooser.js';
import { useScopeName } from './ScopeTabs.js';
import { useDraft, useSave } from './useSave.js';
import type { SavePhase } from './useSave.js';
import { initialView, readOnlyNote, settingsPresentation, workspaceIntro } from './presentation.js';
import type { SettingsView as View } from './presentation.js';
import './settings.css';
export { SettingsFrame } from './Frame.js';

function settingsKey(scope: SettingsScope): readonly string[] {
  if (scope.kind === 'installation') return queryKeys.installationSettings;
  if (scope.kind === 'organization') return queryKeys.organizationSettings(scope.organizationId);
  return queryKeys.workspaceSettings(scope.organizationId, scope.workspaceId);
}

/**
 * One settings level. `framed` levels (installation, organization) render inside
 * SettingsFrame, which owns their heading and level tabs; the workspace level renders
 * its own h2 heading and tabs inside the workspace frame.
 */
export function Settings({ scope, framed = false }: { scope: SettingsScope; framed?: boolean }) {
  const access = useAccess();
  if (useSettingsChoice(scope)) return <SettingsScopeChooser framed={framed} />;
  // The installation level is admin-only: say so instead of reading it and showing the refusal.
  if (scope.kind === 'installation' && !access.isAdmin)
    return access.ready ? <AdministratorsOnly /> : <LoadingState label="Loading settings…" variant="cards" rows={6} />;
  return <SettingsQuery scope={scope} framed={framed} />;
}

function AdministratorsOnly() {
  return (
    <EmptyState title="Installation settings are for administrators">
      The Owner or an Admin changes these. The Organization level and each workspace’s Settings tab show the values that
      apply to your workspaces.
    </EmptyState>
  );
}

function SettingsQuery({ scope, framed }: { scope: SettingsScope; framed: boolean }) {
  const api = useApi();
  const client = useQueryClient();
  const key = settingsKey(scope);
  const identity = JSON.stringify(key);
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => readResult(settingsRead(api, scope, signal)) });
  useEffect(
    () => () => {
      const queryKey: readonly string[] = JSON.parse(identity) as string[];
      // Cancel an unfinished read; the level stays cached so returning shows it at once.
      void client.cancelQueries({ queryKey, exact: true, type: 'inactive' });
    },
    [client, identity],
  );
  return (
    <QueryState query={query} loading={<LoadingState label="Loading settings…" variant="cards" rows={6} />}>
      {(data) => <SettingsView data={data} framed={framed} />}
    </QueryState>
  );
}

function useSettingsForm(data: SettingsData, locked: boolean, capacityLocked: boolean) {
  const client = useQueryClient();
  const scope = data.scope;
  const { draft, change, clear } = useDraft(settingsKey(scope));
  // Parent writes refresh every descendant level that inherits from them.
  const refresh = useCallback(() => {
    const queryKey =
      scope.kind === 'installation'
        ? queryKeys.settings
        : scope.kind === 'organization'
          ? queryKeys.organizationSettings(scope.organizationId)
          : queryKeys.workspaceSettings(scope.organizationId, scope.workspaceId);
    return client.invalidateQueries({ queryKey });
  }, [client, scope]);
  const save = useSave(refresh, clear);
  const built = buildPatch(data, draft);
  const refused = save.state.phase === 'failed' ? refusedRows(save.state.failure, draft) : [];
  const errors: Record<string, string> = { ...built.errors };
  for (const row of refused) errors[row.id] ??= refusedRowText(row);
  const refusal = refusedText(save.state, refused.length > 0 ? refusalSummary(refused, allRows(data)) : undefined);
  const pending = save.state.phase === 'pending';
  const rowProps = (row: RowFacts): ComponentProps<typeof SettingRow> => ({
    row,
    value: draft[row.id],
    error: errors[row.id],
    raise: built.raise[row.id],
    disabled: pending || locked || (capacityLocked && row.id.startsWith('capacity.')),
    onChange: (value: DraftValue | undefined) => {
      change(row.id, value);
      if (!pending) save.reset();
    },
  });
  const discard = () => {
    clear();
    save.reset();
  };
  // After a conflict the level was already read again: show that read instead of fetching a third time.
  const reload = (latest: SettingsData | undefined) => {
    if (!latest) return refresh();
    client.setQueryData(settingsKey(scope), latest);
    return Promise.resolve();
  };
  return { draft, built, refusal, placed: refused.length > 0, save, rowProps, reload, discard };
}

function useSettingsNavigation(scope: SettingsScope) {
  const [search, updateSearch] = useSearchParams();
  const view = initialView(search.toString());
  const setView = (next: View) => {
    if (next === view) return;
    const params = new URLSearchParams(search);
    if (next === 'limits') params.delete('view');
    else params.set('view', next);
    updateSearch(params);
  };
  const workspace = scope.kind === 'workspace' ? scope : undefined;
  const requested = search.get('retentionBatch');
  const batch = workspace && validId(requested ?? undefined) ? requested : null;
  const selectBatch = (id: string | null) => {
    const next = new URLSearchParams(search);
    if (id) next.set('retentionBatch', id);
    else next.delete('retentionBatch');
    updateSearch(next, { replace: batch !== null });
  };
  return { view, setView, workspace, batch, selectBatch };
}

/** The installation's settings are its Owner's and Admins'; the rest are the organization's Admins'. */
function useManages(scope: SettingsScope): boolean {
  const { isAdmin, administers } = useAccess();
  return scope.kind === 'installation' ? isAdmin : administers(scope.organizationId);
}

function SettingsView({ data, framed }: { data: SettingsData; framed: boolean }) {
  const { view, setView, workspace, batch, selectBatch } = useSettingsNavigation(data.scope);
  const { canManageAccess } = useAccess();
  const manages = useManages(data.scope);
  const installation = 'values' in data ? data : undefined;
  return (
    <section className="content-section settings-page">
      {!batch && (
        <>
          {!framed && (
            <header className="settings-header settings-header-workspace">
              <h2 className="sr-only">Settings</h2>
              <p>{workspaceIntro}</p>
            </header>
          )}
          {installation && <ViewSwitch view={view} onChange={setView} access={canManageAccess} />}
          {!manages && <p className="settings-readonly-note">{readOnlyNote}</p>}
          <SettingsPanel data={data} view={view} />
          {workspace && <WorkspaceAgentLabel scope={workspace} />}
          {workspace && <PersonalAgentsSetting scope={workspace} />}
        </>
      )}
      {workspace && manages && <WorkspaceRetention scope={workspace} batch={batch} selectBatch={selectBatch} />}
    </section>
  );
}

/** The body of the chosen view: Upgrade, an access view, or the editable limits. */
function SettingsPanel({ data, view }: { data: SettingsData; view: View }) {
  const name = useScopeName(data.scope);
  const { isAdmin, canManageAccess } = useAccess();
  const manages = useManages(data.scope);
  const form = useSettingsForm(data, !manages, !isAdmin);
  const presentation = settingsPresentation('values' in data, view);
  const access = canManageAccess ? presentation.access : null;
  if (presentation.upgrade)
    return isAdmin ? <Upgrade /> : <p>Only the Owner or an installation Admin can see and run upgrades.</p>;
  if (access) return <AccessViews view={access} />;
  return <SettingsForm data={data} name={name} capacity={presentation.capacity} form={form} locked={!manages} />;
}

function SettingsForm({
  data,
  name,
  capacity,
  form,
  locked,
}: {
  data: SettingsData;
  name: string;
  capacity: boolean;
  form: ReturnType<typeof useSettingsForm>;
  locked: boolean;
}) {
  const { save, built } = form;
  const count = Object.keys(form.draft).length;
  const installation = 'values' in data ? data : undefined;
  const conflict = isConflict(save.state);
  const latest = useLatestSettings(settingsKey(data.scope), data.scope, conflict);
  const status = useInstallationStatus();
  return (
    <>
      <p className="settings-editing">
        Editing <strong>{editingLabel(capacity, name)}</strong>.<CapacityNote scope={data.scope} locked={locked} />
      </p>
      {capacity && installation ? (
        <Capacity data={installation} rowProps={form.rowProps} />
      ) : (
        <LimitRows data={data} name={name} rowProps={form.rowProps} />
      )}
      {!locked && <SaveFailure state={save.state} onReplay={save.replay} />}
      {!locked && (
        <SaveBar
          name={name}
          count={count}
          invalid={Object.keys(built.errors).length}
          state={save.state}
          refused={form.refusal}
          notice={draftNotice(data, built, status.data)}
          waitForEdit={form.placed}
          onDiscard={form.discard}
          onSave={() => built.patch && save.save(data, built.patch)}
        />
      )}
      {conflict && (
        <ChangedElsewhere
          name={name}
          count={count}
          lines={latest.data && conflictLines(data, latest.data, form.draft)}
          onClose={save.reset}
          onReload={() => void form.reload(latest.data).then(save.reset)}
        />
      )}
      {!capacity && !locked && <Retention data={data} />}
    </>
  );
}

/** An organization's own Admin sets everything here but its share of the machines. */
function CapacityNote({ scope, locked }: { scope: SettingsScope; locked: boolean }) {
  const { isAdmin } = useAccess();
  if (locked || isAdmin || scope.kind !== 'organization') return null;
  return ' How much of the shared capacity it may use is set by the Owner or an installation Admin.';
}

function editingLabel(capacity: boolean, name: string): string {
  if (capacity) return 'shared capacity';
  return name === 'installation' ? 'this installation' : name;
}

function isConflict(state: SavePhase): boolean {
  return state.phase === 'failed' && state.failure.protocol?.code === 'conflict';
}

function ViewSwitch({
  view,
  onChange,
  access,
}: {
  view: View;
  onChange: (view: View) => void;
  /** Owners and Admins also get the access views. */
  access: boolean;
}) {
  return (
    <SegmentedFilter
      label="Installation settings"
      value={view}
      onChange={onChange}
      options={[
        { value: 'limits', label: 'Run limits' },
        { value: 'capacity', label: 'Shared capacity' },
        { value: 'upgrade', label: 'Upgrade' },
        ...(access
          ? [
              { value: 'agents' as const, label: 'Agents' },
              { value: 'users' as const, label: 'Users' },
              { value: 'service-accounts' as const, label: 'Service accounts' },
              { value: 'audit' as const, label: 'Audit' },
            ]
          : []),
      ]}
    />
  );
}

function LimitRows({
  data,
  name,
  rowProps,
}: {
  data: SettingsData;
  name: string;
  rowProps: (row: RowFacts) => ComponentProps<typeof SettingRow>;
}) {
  return (
    <ul className="setting-rows" aria-label={`Settings for ${name}`}>
      {'values' in data && <SettingRow {...rowProps(installationRows(data).admin)} />}
      {[...capacityRows(data), ...budgetRows(data)].map((row) => (
        <SettingRow key={row.id} {...rowProps(row)} />
      ))}
      <SettingRow {...rowProps(profileRow(data))} />
      <SettingRow {...rowProps(retentionRow(data))} />
      {'values' in data && <SettingRow {...rowProps(installationRows(data).audit)} />}
    </ul>
  );
}

function WorkspaceRetention({
  scope,
  batch,
  selectBatch,
}: {
  scope: WorkspaceScope;
  batch: string | null;
  selectBatch(id: string | null): void;
}) {
  return (
    <>
      <RetentionControls scope={scope} standalone={{ batch, select: selectBatch }} />
      {!batch && <RetireWorkspace organizationId={scope.organizationId} workspaceId={scope.workspaceId} />}
    </>
  );
}

function Retention({ data }: { data: SettingsData }) {
  const scope = data.scope;
  if (scope.kind === 'workspace') return null;
  return (
    <>
      <ParentRetentionControls key={JSON.stringify(scope)} scope={scope} settingsId={data.id} version={data.version} />
      {scope.kind === 'organization' && <ManageOrganization organizationId={scope.organizationId} />}
    </>
  );
}
