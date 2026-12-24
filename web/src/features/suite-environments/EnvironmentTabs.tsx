import './suite-environments.css';
import { useState } from 'react';
import type { ReactNode } from 'react';
import type { Environment, WorkspaceEnvironment, WorkspaceScope } from '@beetle/contracts/api';
import { Button } from '../../components/Button.js';
import { TabPanel, Tabs } from '../../components/Tabs.js';
import { useWorkspaceEnvironments } from '../environments/useEnvironments.js';
import type { Config } from '../suites/draft.js';
import { EnvironmentPanel } from './EnvironmentPanel.js';
import { entryOf, gaps, limitsOf, replaceEntry, runsIn } from './part.js';
import { useStoredSecrets } from './useStoredSecrets.js';
import type { Stored } from './useStoredSecrets.js';
import type { PartDraft } from './part.js';

export interface EnvironmentEditing {
  readonly draft: PartDraft;
  readonly change: (next: PartDraft) => void;
  readonly savedRevision: string | null;
}
type Props = {
  scope: WorkspaceScope;
  config: Config;
  editing: EnvironmentEditing;
  /** The shared setup's own form. */
  children: ReactNode;
};

const state = (config: Config, draft: PartDraft, item: WorkspaceEnvironment, stored: Stored) => {
  if (!entryOf(draft, item.environment.id)) return 'off';
  const { missing, unknown } = gaps(config, draft, item, stored.items);
  if (missing.length) return 'not ready';
  return unknown.length ? 'not checked' : undefined;
};
/** Entries whose environment has since been archived: they stay until someone removes them. */
function Removed({ editing, environments }: { editing: EnvironmentEditing; environments: readonly Environment[] }) {
  const gone = editing.draft.environments.filter(
    (entry) => !environments.some((item) => item.id === entry.environmentId),
  );
  if (!gone.length) return null;
  return (
    <p className="editor-note">
      This suite still lists {gone.length === 1 ? 'an archived environment' : `${gone.length} archived environments`}.{' '}
      <Button
        variant="text"
        size="sm"
        onClick={() =>
          editing.change(gone.reduce((draft, entry) => replaceEntry(draft, entry.environmentId, null), editing.draft))
        }
      >
        Remove
      </Button>
    </p>
  );
}
/** A write that no environment has been ticked for cannot be saved in a suite that supports prod. */
function Unchosen({ config, draft, environments }: Omit<PanelInput, 'items'>) {
  const open = limitsOf(config, draft, environments).filter(
    (limit) => limit.explicit && !draft.environments.some((entry) => runsIn(draft, limit, entry.environmentId)),
  );
  if (!open.length) return null;
  return (
    <p className="editor-note suite-environment-unchosen" role="status">
      This suite supports prod, so choose on the environment tabs where these run:{' '}
      {open.map((limit) => limit.label).join(', ')}.
    </p>
  );
}
type PanelInput = {
  config: Config;
  draft: PartDraft;
  items: readonly WorkspaceEnvironment[];
  environments: readonly Environment[];
};
/** "Shared, local, stage, prod". Without environments in the organisation the shared form stands alone. */
export function EnvironmentTabs({ scope, config, editing, children }: Props) {
  const items = useWorkspaceEnvironments(scope).data?.items ?? [];
  const environments = items.map((item) => item.environment);
  const [selected, setSelected] = useState('shared');
  const storedIn = useStoredSecrets(scope, config, editing.draft, items);
  if (!items.length && !editing.draft.environments.length) return <>{children}</>;
  const item = items.find((entry) => entry.environment.id === selected);
  return (
    <>
      <Tabs
        label="Shared setup and environments"
        idBase="suite-environment"
        size="sm"
        items={[
          { id: 'shared', label: 'Shared' },
          ...items.map((entry) => ({
            id: entry.environment.id,
            label: entry.environment.name,
            count: state(config, editing.draft, entry, storedIn(entry.environment.id)),
          })),
        ]}
        selected={item ? selected : 'shared'}
        onSelect={setSelected}
      />
      <TabPanel idBase="suite-environment" id={item ? selected : 'shared'}>
        {item ? (
          <div className="editor-sections">
            <EnvironmentPanel
              key={item.environment.id}
              scope={scope}
              item={item}
              stored={storedIn(item.environment.id)}
              environments={environments}
              config={config}
              draft={editing.draft}
              change={editing.change}
              savedRevision={editing.savedRevision}
            />
          </div>
        ) : (
          <div className="editor-sections">
            {editing.draft.environments.length > 0 && (
              <p className="editor-note">
                Write <code>{'${NAME}'}</code> anywhere a value is expected, numbers and durations included, and set it
                for each environment.
              </p>
            )}
            <Unchosen config={config} draft={editing.draft} environments={environments} />
            <Removed editing={editing} environments={environments} />
            {children}
          </div>
        )}
      </TabPanel>
    </>
  );
}
