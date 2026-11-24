import { useEffect, useRef, useId, useState } from 'react';
import type { RefObject } from 'react';
import { Link } from 'react-router-dom';
import { Button, buttonClass } from '../../../components/Button.js';
import { HeaderIcon } from './HeaderIcon.js';

import { provisionalDownload } from './provisional-download.js';
import type { DownloadKind, ProvisionalSnapshot } from './provisional-download.js';

export function LiveDownloads({
  ordinal,
  snapshot,
  onScript,
  zipHref,
}: {
  ordinal: number | null;
  snapshot: ProvisionalSnapshot | null;
  onScript(): void;
  zipHref?: string | undefined;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const { save, saving, message } = useProvisionalSave(snapshot);
  const descriptionId = useId();
  const label = ordinal === null ? 'Saved script versions' : `Script for revision ${ordinal}`;

  useCloseOnOutside(ref);
  return (
    // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- <details> is a native disclosure; Escape closes it like a menu.
    <details
      className="live-downloads"
      ref={ref}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && ref.current?.open) {
          event.preventDefault();
          event.stopPropagation();
          ref.current.open = false;
          ref.current.querySelector('summary')?.focus();
        }
      }}
    >
      <summary role="button" className="btn btn-secondary live-icon-action" aria-label="Download" title="Download">
        <HeaderIcon kind="download" />
      </summary>
      <div className="live-download-menu" role="group" aria-label="Run downloads">
        {!snapshot && <p className="live-download-note">Waiting for live observations</p>}
        <Button variant="text" disabled={!snapshot || saving} onClick={() => save('report')}>
          <span>Report so far</span>
          <Kind ext=".txt" description="Provisional text report" />
        </Button>
        <Button variant="text" disabled={!snapshot || saving} onClick={() => save('metrics')}>
          <span>Metrics so far</span>
          <Kind ext=".csv" description="Provisional chart windows" />
        </Button>
        {message && <p role="alert">{message}</p>}
        {zipHref && (
          <Link
            to={zipHref}
            className={buttonClass('text', 'md')}
            onClick={() => {
              if (ref.current) ref.current.open = false;
            }}
          >
            <span>{ordinal === null ? 'Download saved script ZIP' : `Download revision ${ordinal} ZIP`}</span>
            <Kind ext=".zip" description="script.js, runs with plain k6" />
          </Link>
        )}

        <Button
          variant="text"
          aria-describedby={descriptionId}
          onClick={() => {
            if (ref.current) ref.current.open = false;
            ref.current?.querySelector('summary')?.focus();
            onScript();
          }}
        >
          <span>{label}</span>{' '}
          <small>
            <span aria-hidden="true">.js</span>
            <span className="sr-only">(.js)</span>
          </small>
        </Button>
        <span id={descriptionId} hidden>
          Standalone JavaScript, runs with plain k6
        </span>
      </div>
    </details>
  );
}

function useCloseOnOutside(ref: RefObject<HTMLDetailsElement | null>) {
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target) && ref.current) ref.current.open = false;
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [ref]);
}

/** The file type at the row's end; the longer description stays for assistive technology. */
function Kind({ ext, description, id }: { ext: string; description: string; id?: string }) {
  return (
    <small id={id}>
      <span aria-hidden="true">{ext}</span>
      <span className="sr-only">{`${description} (${ext})`}</span>
    </small>
  );
}

function useProvisionalSave(snapshot: ProvisionalSnapshot | null) {
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  function save(kind: DownloadKind) {
    if (!snapshot || saving) return;
    setMessage('');
    setSaving(true);
    try {
      const file = provisionalDownload(kind, snapshot);
      saveFile(file);
    } catch {
      setMessage('Could not prepare the provisional download. Try again.');
    } finally {
      // Keep a single object URL per menu during the browser's download handoff.
      setTimeout(() => {
        setSaving(false);
      }, 1000);
    }
  }
  return { save, saving, message };
}

function saveFile({ filename, type, text }: ReturnType<typeof provisionalDownload>) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
  } finally {
    // Let Chromium start the download before revoking the URL.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
