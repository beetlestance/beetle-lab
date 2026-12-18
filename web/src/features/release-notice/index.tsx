import { useEffect, useState } from 'react';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Checkbox } from '../../components/Fields.js';
import {
  checksEnabled,
  dismissedUpdate,
  dismissUpdate,
  dismissWhatsNew,
  isNewer,
  latestRelease,
  parseVersion,
  pendingWhatsNew,
  releaseNotesUrl,
  setChecksEnabled,
  whatsNewPath,
} from './model.js';
import './release-notice.css';

export { checkView, upgradeKnown, useReleaseCheck, type CheckView } from './check.js';
export { checksEnabled, compareVersions, releaseNotesUrl } from './model.js';
export { useTargetFloor, type FloorStatus } from './floor-check.js';
export { releaseFloorUrl } from './floor.js';

const browserFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

/** One check per mount, off the query cache so a failure never reads as a lost Beetle connection. */
function useAvailableUpdate(installed: string | null, fetcher: typeof fetch): string | null {
  const [latest, setLatest] = useState<string | null>(null);
  useEffect(() => {
    if (!installed || !parseVersion(installed) || !checksEnabled()) return;
    const controller = new AbortController();
    void latestRelease(fetcher, controller.signal).then((version) => {
      if (!controller.signal.aborted && version && isNewer(version, installed) && dismissedUpdate() !== version)
        setLatest(version);
    });
    return () => controller.abort();
  }, [installed, fetcher]);
  return latest;
}

function Dismiss({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="text" size="sm" className="release-notice-dismiss" aria-label={label} onClick={onClick}>
      <span aria-hidden="true">×</span>
    </Button>
  );
}

/**
 * "Update available" and "What's new" cards for every page. `installed` is the web bundle's
 * release; a development build (no valid version) shows nothing and makes no request.
 */
export function ReleaseNotice({
  installed,
  fetcher = browserFetch,
}: {
  installed: string | null;
  fetcher?: typeof fetch;
}) {
  const update = useAvailableUpdate(installed, fetcher);
  const [hiddenUpdate, setHiddenUpdate] = useState<string | null>(null);
  const [whatsNew, setWhatsNew] = useState<string | null>(null);
  useEffect(() => setWhatsNew(installed ? pendingWhatsNew(installed) : null), [installed]);
  const showUpdate = update && update !== hiddenUpdate ? update : null;
  if (!showUpdate && !whatsNew) return null;
  return (
    <aside className="release-notice" aria-label="Release notices">
      {showUpdate && (
        <Banner
          tone="info"
          live={false}
          title="Update available"
          actions={
            <Dismiss
              label={`Dismiss update ${showUpdate}`}
              onClick={() => {
                dismissUpdate(showUpdate);
                setHiddenUpdate(showUpdate);
              }}
            />
          }
        >
          Version {showUpdate} is ready to install ·{' '}
          <a href={releaseNotesUrl(showUpdate)} target="_blank" rel="noopener noreferrer">
            View release notes
          </a>
        </Banner>
      )}
      {whatsNew && (
        <Banner
          tone="info"
          live={false}
          title={`What's new in ${whatsNew}`}
          actions={
            <Dismiss
              label={`Dismiss what's new in ${whatsNew}`}
              onClick={() => {
                dismissWhatsNew();
                setWhatsNew(null);
              }}
            />
          }
        >
          Beetle Lab is now on version {whatsNew} · <a href={whatsNewPath}>Read the release notes</a>
        </Banner>
      )}
    </aside>
  );
}

/** Settings › Installation › Upgrade: the per-browser opt-out. Off means no request at all. */
export function UpdateCheckSetting() {
  const [enabled, setEnabled] = useState(checksEnabled);
  return (
    <Checkbox
      label="Check for updates"
      hint="Once a day this browser asks GitHub (api.github.com) for the latest release and shows a notice when a newer one exists. Nothing about this installation is sent. Applies to this browser only."
      checked={enabled}
      onChange={(event) => {
        setChecksEnabled(event.currentTarget.checked);
        setEnabled(checksEnabled());
      }}
    />
  );
}
