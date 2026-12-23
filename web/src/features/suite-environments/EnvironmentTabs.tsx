import './suite-environments.css';
import { useState } from 'react';
import type { ReactNode } from 'react';
import type { Environment, WorkspaceScope } from '@beetle/contracts/api';
import { Button } from '../../components/Button.js';
import { TabPanel, Tabs } from '../../components/Tabs.js';
import { useEnvironments } from '../environments/useEnvironments.js';
import type { InputCatalog } from '../suite-editor/fields.js';
import type { Config } from '../suites/draft.js';
import { EnvironmentPanel } from './EnvironmentPanel.js';
import { entryOf, gaps, replaceEntry } from './part.js';
import type { PartDraft } from './part.js';
import { NewRequestOffer, ServiceField } from './SharedExtras.js';

export interface EnvironmentEditing {
  readonly draft: PartDraft;
  readonly change: (next: PartDraft) => void;
  /** Request identifiers of the revision the draft started from. */
  readonly before: ReadonlySet<string>;
  readonly savedRevision: string | null;
}
type Props = {
  scope: WorkspaceScope;
  config: Config;
  inputs: InputCatalog;
  editing: EnvironmentEditing;
  /** The shared setup's own form. */
  children: ReactNode;
};

const state = (config: Config, draft: PartDraft, environment: Environment) => {
  const entry = entryOf(draft, environment.id);
  if (!entry) return 'off';
  return gaps(config, draft.service, environment, entry).length ? 'not ready' : undefined;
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
/** "Shared, local, stage, prod". Without environments in the workspace the shared form stands alone. */
export function EnvironmentTabs({ scope, config, inputs, editing, children }: Props) {
  const environments = useEnvironments(scope).data?.items ?? [];
  const [selected, setSelected] = useState('shared');
  if (!environments.length && !editing.draft.environments.length) return <>{children}</>;
  const environment = environments.find((item) => item.id === selected);
  const common = { draft: editing.draft, change: editing.change, environments };
  return (
    <>
      <Tabs
        label="Shared setup and environments"
        idBase="suite-environment"
        size="sm"
        items={[
          { id: 'shared', label: 'Shared' },
          ...environments.map((item) => ({ id: item.id, label: item.name, count: state(config, editing.draft, item) })),
        ]}
        selected={environment ? selected : 'shared'}
        onSelect={setSelected}
      />
      <TabPanel idBase="suite-environment" id={environment ? selected : 'shared'}>
        {environment ? (
          <div className="editor-sections">
            <EnvironmentPanel
              key={environment.id}
              environment={environment}
              config={config}
              draft={editing.draft}
              change={editing.change}
              inputs={inputs}
              savedRevision={editing.savedRevision}
            />
          </div>
        ) : (
          <div className="editor-sections">
            <ServiceField {...common} scope={scope} />
            <NewRequestOffer {...common} config={config} before={editing.before} />
            <Removed editing={editing} environments={environments} />
            {children}
          </div>
        )}
      </TabPanel>
    </>
  );
}
