const intro =
  "Each setting is inherited from installation to organization to workspace. Set a value to override what comes from above, or inherit again. Each level saves on its own, and a run keeps the values it started with. A workspace's own values are in its Settings tab.";
/** Inside a workspace (its Settings tab) only the workspace level is edited. */
export const workspaceIntro =
  'Values set here apply to this workspace only. Anything left to inherit follows the organization and installation settings.';
const upgradeIntro =
  'Which release this installation runs and how to upgrade it. Upgrades run on the host, in one step.';
const automationIntro =
  'The token scripts, CI and AI agents use to call this installation. Only you can create, replace or delete it, here.';
const capacityIntro =
  'Capacity every run on this installation shares. A run that does not fit waits in the queue; nothing running is ever stopped to make room.';

export type SettingsView = 'limits' | 'capacity' | 'automation' | 'upgrade';
/** `?view=upgrade` opens Upgrade directly, as the paused-for-upgrade banner links. */
export function initialView(search: string): SettingsView {
  const view = new URLSearchParams(search).get('view');
  return view === 'capacity' || view === 'automation' || view === 'upgrade' ? view : 'limits';
}

export function settingsPresentation(installation: boolean, view: SettingsView) {
  const capacity = installation && view === 'capacity';
  const upgrade = installation && view === 'upgrade';
  const automation = installation && view === 'automation';
  return { capacity, upgrade, automation, description: description(upgrade, capacity, automation) };
}
function description(upgrade: boolean, capacity: boolean, automation: boolean): string {
  if (upgrade) return upgradeIntro;
  if (automation) return automationIntro;
  return capacity ? capacityIntro : intro;
}
