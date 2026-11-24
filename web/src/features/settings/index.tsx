import { useCallback, useEffect } from 'react';
import type { ComponentProps } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { SettingsScope, WorkspaceScope } from '@beetle/contracts/api';
import { QueryState } from '../../components/QueryState.js';
import { LoadingState } from '../../components/States.js';
import { SegmentedFilter } from '../../components/SegmentedFilter.js';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { validId } from '../../app/routes.js';
import { RetireWorkspace } from '../namespace-deletion/Retire.js';
import { ManageOrganization } from '../organizations/Manage.js';
import { ParentRetentionControls } from '../retention/Parent.js';
import { RetentionControls } from '../retention/index.js';
import { Capacity } from './Capacity.js';
import { Upgrade } from '../upgrade/index.js';
import { settingsRead } from './intents.js';
import type { SettingsData } from './intents.js';
import type { DraftValue, RowFacts } from './model.js';
import { budgetRows, installationRows, profileRow, retentionRow } from './model.js';
import { conflictLines, useLatestSettings } from './conflict.js';
import { allRows, buildPatch } from './patch.js';
import { refusalSummary, refusedRows, refusedRowText } from './refusal.js';
import { SettingRow } from './Row.js';
import { ChangedElsewhere, refusedText, SaveBar, SaveFailure } from './SaveBar.js';
import { SettingsScopeChooser, useSettingsChoice } from './ScopeChooser.js';
import { ScopeTabs, useScopeName } from './ScopeTabs.js';
import { useDraft, useSave } from './useSave.js';
import type { SavePhase } from './useSave.js';
import './settings.css';

function settingsKey(scope: SettingsScope): readonly string[] {
  if (scope.kind === 'installation') return queryKeys.installationSettings;
  if (scope.kind === 'organization') return queryKeys.organizationSettings(scope.organizationId);
  return queryKeys.workspaceSettings(scope.organizationId, scope.workspaceId);
}

export function Settings({ scope }: { scope: SettingsScope }) {
  if (useSettingsChoice(scope)) return <SettingsScopeChooser />;
  return <SettingsQuery scope={scope} />;
}

function SettingsQuery({ scope }: { scope: SettingsScope }) {
  const api = useApi();
  const client = useQueryClient();
  const key = settingsKey(scope);
  const identity = JSON.stringify(key);
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => readResult(settingsRead(api, scope, signal)) });
  useEffect(
    () => () => {
      const queryKey: readonly string[] = JSON.parse(identity) as string[];
      void client.cancelQueries({ queryKey, exact: true });
      client.removeQueries({ queryKey, exact: true });
    },
    [client, identity],
  );
  return (
    <QueryState query={query} loading={<LoadingState label="Loading settings…" variant="cards" rows={6} />}>
      {(data) => <SettingsView data={data} />}
    </QueryState>
  );
}

const intro =
  'Each setting is inherited from installation to organization to workspace. Set a value to override what comes from above, or inherit again. Each level saves on its own, and a run keeps the values it started with.';
const upgradeIntro =
  'Which release this installation runs and how to move it to the next one. Upgrades run on the host, one release at a time.';
const capacityIntro =
  'Capacity every run on this installation shares. A run that does not fit waits in the queue; nothing running is ever stopped to make room.';

function useSettingsForm(data: SettingsData) {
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
    disabled: pending,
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

type SettingsView = 'limits' | 'capacity' | 'upgrade';
/** `?view=upgrade` opens Upgrade directly, as the paused-for-upgrade banner links. */
function initialView(search: string): SettingsView {
  const view = new URLSearchParams(search).get('view');
  return view === 'capacity' || view === 'upgrade' ? view : 'limits';
}

function useSettingsNavigation(scope: SettingsScope) {
  const [search, updateSearch] = useSearchParams();
  const view = initialView(search.toString());
  const setView = (next: SettingsView) => {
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

function SettingsView({ data }: { data: SettingsData }) {
  const name = useScopeName(data.scope);
  const { view, setView, workspace, batch, selectBatch } = useSettingsNavigation(data.scope);
  const form = useSettingsForm(data);
  const installation = 'values' in data ? data : undefined;
  const { capacity, upgrade, description } = settingsPresentation(!!installation, view);
  return (
    <section className="content-section settings-page">
      {!batch && (
        <>
          <header className="settings-header">
            {workspace ? <h2>Settings</h2> : <h1>Settings</h1>}
            <p>{description}</p>
          </header>
          <ScopeTabs scope={data.scope} />
          {installation && <ViewSwitch view={view} onChange={setView} />}
          {upgrade ? <Upgrade /> : <SettingsForm data={data} name={name} capacity={!!capacity} form={form} />}
        </>
      )}
      {workspace && <WorkspaceRetention scope={workspace} batch={batch} selectBatch={selectBatch} />}
    </section>
  );
}

function settingsPresentation(installation: boolean, view: SettingsView) {
  const capacity = installation && view === 'capacity';
  const upgrade = installation && view === 'upgrade';
  return { capacity, upgrade, description: upgrade ? upgradeIntro : capacity ? capacityIntro : intro };
}

function SettingsForm({
  data,
  name,
  capacity,
  form,
}: {
  data: SettingsData;
  name: string;
  capacity: boolean;
  form: ReturnType<typeof useSettingsForm>;
}) {
  const { save, built } = form;
  const count = Object.keys(form.draft).length;
  const installation = 'values' in data ? data : undefined;
  const conflict = isConflict(save.state);
  const latest = useLatestSettings(settingsKey(data.scope), data.scope, conflict);
  return (
    <>
      <p className="settings-editing">
        Editing <strong>{editingLabel(capacity, name)}</strong>.
      </p>
      {capacity && installation ? (
        <Capacity data={installation} rowProps={form.rowProps} />
      ) : (
        <LimitRows data={data} name={name} rowProps={form.rowProps} />
      )}
      <SaveFailure state={save.state} onReplay={save.replay} />
      <SaveBar
        name={name}
        count={count}
        invalid={Object.keys(built.errors).length}
        state={save.state}
        refused={form.refusal}
        waitForEdit={form.placed}
        onDiscard={form.discard}
        onSave={() => built.patch && save.save(data, built.patch)}
      />
      {conflict && (
        <ChangedElsewhere
          name={name}
          count={count}
          lines={latest.data && conflictLines(data, latest.data, form.draft)}
          onClose={save.reset}
          onReload={() => void form.reload(latest.data).then(save.reset)}
        />
      )}
      {!capacity && <Retention data={data} />}
    </>
  );
}

function editingLabel(capacity: boolean, name: string): string {
  if (capacity) return 'shared capacity';
  return name === 'installation' ? 'this installation' : name;
}

function isConflict(state: SavePhase): boolean {
  return state.phase === 'failed' && state.failure.protocol?.code === 'conflict';
}

function ViewSwitch({ view, onChange }: { view: SettingsView; onChange: (view: SettingsView) => void }) {
  return (
    <SegmentedFilter
      label="Installation settings"
      value={view}
      onChange={onChange}
      options={[
        { value: 'limits', label: 'Run limits' },
        { value: 'capacity', label: 'Shared capacity' },
        { value: 'upgrade', label: 'Upgrade' },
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
      {budgetRows(data).map((row) => (
        <SettingRow key={row.id} {...rowProps(row)} />
      ))}
      <SettingRow {...rowProps(profileRow(data))} />
      <SettingRow {...rowProps(retentionRow(data))} />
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
