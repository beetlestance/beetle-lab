import { Component, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '../components/Button.js';
import { useOptionalEditor } from '../components/Editor.js';
import { EmptyState, LoadingState } from '../components/States.js';

const RELOADED_AT = 'beetle.page-reload';
const RELOAD_GAP_MS = 60_000;

/** Pages whose code did not arrive: a release replaced the files, or the sign-in in front of Lab ended. */
const missingCode = new WeakSet<Error>();
window.addEventListener('vite:preloadError', (event) => missingCode.add(event.payload));

interface BoundaryProps {
  children: ReactNode;
  /** A change of key (the address) gives the next page a fresh start. */
  resetKey?: string;
  /** False where the page holds unsaved work of its own. */
  autoReload?: boolean;
}
interface BoundaryState {
  error: unknown;
  failed: boolean;
  key?: string | undefined;
}

/** Without a boundary React removes the whole app when a page throws, and the tab is blank. */
export class PageBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: null, failed: false };

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    // No key: the page that failed is the one being opened, which the kept state does not know yet.
    return { error, failed: true, key: undefined };
  }

  static getDerivedStateFromProps({ resetKey }: BoundaryProps, state: BoundaryState): BoundaryState {
    return state.key === resetKey || (state.failed && state.key === undefined)
      ? { ...state, key: resetKey }
      : { error: null, failed: false, key: resetKey };
  }

  override render() {
    const { children, autoReload = true } = this.props;
    if (!this.state.failed) return children;
    const { error } = this.state;
    return <PageFailed outdated={error instanceof Error && missingCode.has(error)} autoReload={autoReload} />;
  }
}

function PageFailed({ outdated, autoReload }: { outdated: boolean; autoReload: boolean }) {
  const draft = useOptionalEditor()?.busy === true;
  const [reloading, setReloading] = useState(() => outdated && autoReload && !draft && !reloadedLately());
  useEffect(() => {
    if (!reloading) return;
    let current = true;
    void reachable().then((yes) => {
      if (!current) return;
      if (!yes || !rememberReload()) setReloading(false);
      else window.location.reload();
    });
    return () => {
      current = false;
    };
  }, [reloading]);
  if (reloading) return <LoadingState label="Loading the current version…" />;
  return (
    <EmptyState
      title={outdated ? 'This page could not load' : 'Something went wrong on this page'}
      actions={
        <Button variant="primary" onClick={() => window.location.reload()}>
          Reload
        </Button>
      }
    >
      {outdated && 'Beetle Lab was updated, your sign-in ended, or the connection dropped since you opened this tab. '}
      Reloading loses unsaved changes in this tab.
    </EmptyState>
  );
}

/** A sign-in page or a refusal in front of Lab counts: the reload is what leads the person through it. */
async function reachable(): Promise<boolean> {
  try {
    const reply = await fetch(window.location.href, {
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    return reply.status < 500;
  } catch {
    return false;
  }
}

/** One automatic reload a minute, so a page that keeps failing ends in the message and not in a loop. */
function reloadedLately(): boolean {
  try {
    return Date.now() - Number(window.sessionStorage.getItem(RELOADED_AT) ?? 0) < RELOAD_GAP_MS;
  } catch {
    return true;
  }
}
function rememberReload(): boolean {
  try {
    window.sessionStorage.setItem(RELOADED_AT, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}
