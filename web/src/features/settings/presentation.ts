const intro =
  'Each setting is inherited from installation to organization to workspace. Set a value to override what comes from above, or inherit again. Each level saves on its own, and a run keeps the values it started with.';
const upgradeIntro =
  'Which release this installation runs and how to move it to the next one. Upgrades run on the host, one release at a time.';
const capacityIntro =
  'Capacity every run on this installation shares. A run that does not fit waits in the queue; nothing running is ever stopped to make room.';

export type SettingsView = 'limits' | 'capacity' | 'upgrade';
/** `?view=upgrade` opens Upgrade directly, as the paused-for-upgrade banner links. */
export function initialView(search: string): SettingsView {
  const view = new URLSearchParams(search).get('view');
  return view === 'capacity' || view === 'upgrade' ? view : 'limits';
}

export function settingsPresentation(installation: boolean, view: SettingsView) {
  const capacity = installation && view === 'capacity';
  const upgrade = installation && view === 'upgrade';
  return { capacity, upgrade, description: upgrade ? upgradeIntro : capacity ? capacityIntro : intro };
}
