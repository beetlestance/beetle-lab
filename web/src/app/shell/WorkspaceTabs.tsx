import { useNavMemory } from '../nav-memory.js';
import { sectionMemoryKey, sectionRoot, workspaceSections } from '../navigation.js';
import type { WorkspaceSection } from '../navigation.js';
import { NavTabs } from '../../components/Tabs.js';
import { useAccess } from '../access.js';

export type { WorkspaceSection } from '../navigation.js';

const labels: Record<WorkspaceSection, string> = {
  overview: 'Overview',
  suites: 'Suites',
  runs: 'Runs',
  inputs: 'Inputs',
  environments: 'Environments',
  exports: 'Exports',
  settings: 'Settings',
  access: 'Access',
};

/**
 * The one workspace section bar: Overview, Suites, Runs, Inputs, Environments, Exports and Settings, plus Access for the organization's Admins.
 * The current tab leads to its section's root; every other tab returns to the last
 * location visited inside its section in this workspace, else to its root.
 */
export function WorkspaceTabs({
  organizationId,
  workspaceId,
  current,
}: {
  organizationId: string;
  workspaceId: string;
  current: WorkspaceSection | undefined;
}) {
  const { recall } = useNavMemory();
  // Access is for those who administer the organization; everyone else never sees the tab.
  const manages = useAccess().can('admin', workspaceId);
  const items = workspaceSections
    .filter((section) => section !== 'access' || manages || current === 'access')
    .map((section) => {
      const root = sectionRoot(organizationId, workspaceId, section);
      const memory = section === current ? undefined : recall(sectionMemoryKey(organizationId, workspaceId, section));
      return { key: section, to: memory ?? root, label: labels[section], current: section === current };
    });
  return <NavTabs label="Workspace sections" items={items} />;
}
