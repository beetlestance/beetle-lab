const intro =
  "Each setting is inherited from installation to organization to workspace. Set a value to override what comes from above, or inherit again. Each level saves on its own, and a run keeps the values it started with. A workspace's own values are in its Settings tab.";
/** Inside a workspace (its Settings tab) only the workspace level is edited. */
export const workspaceIntro =
  'Values set here apply to this workspace only. Anything left to inherit follows the organization and installation settings.';
const upgradeIntro =
  'Which release this installation runs and how to upgrade it. Upgrades run on the host, in one step.';
const capacityIntro =
  'Capacity every run on this installation shares. A run that does not fit waits in the queue; nothing running is ever stopped to make room.';
const usersIntro =
  'Everyone who signed in through the identity provider. Anyone the provider admits can sign in; they see nothing until someone gives them a role in an organization.';
const serviceAccountsIntro =
  'Machine identities of the identity provider that scripts and CI use. Register one here to let its tokens in; Lab issues no tokens for them.';
const agentsIntro =
  'The machines that run load engines. The bundled agent is part of this installation; a remote agent runs on another host and dials in, so that host needs no inbound port.';
const auditIntro = 'Who changed access, tokens and settings, and who was refused. Newest first.';
/** Shown to everyone who does not administer this level: its settings are read-only for them. */
export const readOnlyNote = 'Only an Admin of the organization can change settings. You can read them here.';

/** Installation views that manage access; only an Owner or Admin sees them. */
export const accessViews = ['agents', 'users', 'service-accounts', 'audit'] as const;
export type AccessView = (typeof accessViews)[number];
export type SettingsView = 'limits' | 'capacity' | 'upgrade' | AccessView;
/** `?view=upgrade` opens Upgrade directly, as the paused-for-upgrade banner links. */
export function initialView(search: string): SettingsView {
  const view = new URLSearchParams(search).get('view');
  if (view === 'capacity' || view === 'upgrade') return view;
  return accessViews.find((candidate) => candidate === view) ?? 'limits';
}

export function settingsPresentation(installation: boolean, view: SettingsView) {
  const capacity = installation && view === 'capacity';
  const upgrade = installation && view === 'upgrade';
  const access = installation ? (accessViews.find((candidate) => candidate === view) ?? null) : null;
  return { capacity, upgrade, access, description: description(upgrade, capacity, access) };
}
function description(upgrade: boolean, capacity: boolean, access: AccessView | null): string {
  if (upgrade) return upgradeIntro;
  if (access === 'agents') return agentsIntro;
  if (access === 'users') return usersIntro;
  if (access === 'service-accounts') return serviceAccountsIntro;
  if (access === 'audit') return auditIntro;
  return capacity ? capacityIntro : intro;
}
