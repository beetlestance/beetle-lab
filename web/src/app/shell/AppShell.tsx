import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { routes } from '../routes.js';
import { useSessionAccess } from '../session.js';
import { SettingsScopeContext, useSettingsScope } from '../settings-scope.js';
import { badgeScope, navItems, shellScope } from '../navigation.js';
import type { NavItem, ShellScope } from '../navigation.js';
import { useAccess } from '../access.js';
import { useNavMemory, useRememberLocation } from '../nav-memory.js';
import { Badge, Status } from '../../components/Badge.js';
import { ThemeSwitch } from '../../components/ThemeSwitch.js';
import { BeetleMark } from './BeetleMark.js';
import { ScopeSwitcher } from './ScopeSwitcher.js';
import { ActiveRunBadge } from './ActiveRunBadge.js';
import { ConnectionBanner } from './ConnectionBanner.js';
import { UpgradeBanner } from '../../features/upgrade/UpgradeBanner.js';
import { StorageStallBanner } from '../../features/storage-stall/StorageStallBanner.js';
import { UpgradeOffline } from '../../features/upgrade/offline.js';
import { ReleaseNotice } from '../../features/release-notice/index.js';
import { bundledVersion } from '../../features/release-notice/model.js';
import './shell.css';

export type AppShellProps = {
  children: ReactNode;
  /** Opens command search; the shell's Search entry and ⌘K both call it. */
  onSearch: () => void;
};

/** Header from every Penpot board plus the phone menu sheet ("Phone / Menu open"). */
/**
 * The organization the switcher names. Pages outside any organization (Engines,
 * installation Settings) keep naming the one the person came from, as the nav does.
 */
function switcherScope(pathname: string, remembered: ShellScope): ShellScope {
  const scope = shellScope(pathname);
  if (scope.organizationId || !remembered.organizationId) return scope;
  return { organizationId: remembered.organizationId };
}

export function AppShell({ children, onSearch }: AppShellProps) {
  const { pathname } = useLocation();
  const settingsScope = useSettingsScope(pathname);
  useRememberLocation(settingsScope);
  const { readOnly, signOut, signedInAs } = useSessionAccess();
  const { menuOpen, menuButton, setMenuOpen } = usePhoneMenu(pathname);
  return (
    <div className="shell" data-menu-open={menuOpen || undefined} data-read-only={readOnly || undefined}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="shell-header">
        <Link className="shell-brand" to={routes.organizations} aria-label="Beetle Lab home">
          <BeetleMark />
          <span className="shell-brand-name">Beetle Lab</span>
        </Link>
        <ScopeSwitcher key={pathname} scope={switcherScope(pathname, settingsScope)} path={pathname} />
        <button
          ref={menuButton}
          type="button"
          className="btn btn-secondary btn-sm shell-menu-button"
          aria-expanded={menuOpen}
          aria-controls="shell-menu"
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? 'Close' : 'Menu'}
        </button>
        <div className="shell-menu" id="shell-menu">
          <ShellNav pathname={pathname} remembered={settingsScope} onNavigate={() => setMenuOpen(false)} />
          <div className="shell-tools">
            {readOnly && (
              <Badge tone="history">
                <Status tone="info">Restored · read-only</Status>
              </Badge>
            )}
            <button
              type="button"
              className="btn btn-sm shell-search"
              aria-haspopup="dialog"
              aria-keyshortcuts="Control+K Meta+K"
              onClick={onSearch}
            >
              {/* The name extends the visible word, so it stays "Search commands" without an
                  aria-label that would hide the visible label (label-content-name-mismatch). */}
              {'Search '}
              <span className="sr-only">commands</span>
              <kbd aria-hidden="true">⌘K</kbd>
            </button>
            <ThemeSwitch className="shell-theme" />
            {signOut && signedInAs && <span className="shell-account">{signedInAs}</span>}
            {!readOnly && <ProfileLinks pathname={pathname} />}
            {signOut && (
              <button type="button" className="btn btn-text btn-sm shell-sign-out" onClick={signOut}>
                Sign out
              </button>
            )}
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="shell-main" inert={menuOpen}>
        {/* During an announced upgrade a stopped backend is expected: offline, not lost. */}
        <UpgradeOffline>
          <ConnectionBanner />
          <UpgradeBanner />
          <StorageStallBanner />
        </UpgradeOffline>
        <ReleaseNotice installed={bundledVersion} />
        <SettingsScopeContext.Provider value={settingsScope}>{children}</SettingsScopeContext.Provider>
      </main>
    </div>
  );
}

/** The person's own pages. The loopback browser has no identity, so it has no agents of its own. */
function ProfileLinks({ pathname }: { pathname: string }) {
  const { me } = useAccess();
  const links = [
    { to: routes.profileTokens, label: 'My tokens' },
    { to: routes.profileLocalValues, label: 'My local values' },
    ...(me && me.via !== 'local' ? [{ to: routes.profileAgents, label: 'My agents' }] : []),
  ];
  return links.map((link) => (
    <Link
      key={link.to}
      className="btn btn-text btn-sm shell-tokens"
      to={link.to}
      aria-current={pathname === link.to ? 'page' : undefined}
    >
      {link.label}
    </Link>
  ));
}

function usePhoneMenu(pathname: string) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setMenuOpen(false);
  }
  useEffect(() => {
    if (!menuOpen) return;
    const compact = window.matchMedia?.('(max-width: 1100px)');
    const onResize = () => {
      if (!compact?.matches) setMenuOpen(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (
        document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
        )
      )
        return;
      setMenuOpen(false);
      menuButton.current?.focus();
    };
    compact?.addEventListener('change', onResize);
    window.addEventListener('keydown', onEscape);
    return () => {
      compact?.removeEventListener('change', onResize);
      window.removeEventListener('keydown', onEscape);
    };
  }, [menuOpen]);
  return { menuOpen, menuButton, setMenuOpen };
}

/** Each item returns to the last location visited inside it; the current item to its root. */
function ShellNav({
  pathname,
  remembered,
  onNavigate,
}: {
  pathname: string;
  remembered: ShellScope;
  onNavigate: () => void;
}) {
  const { recall } = useNavMemory();
  const access = useAccess();
  // Engines needs a visible workspace; Settings outside an organization is the installation's, for the Owner and its Admins.
  const offered = (item: NavItem) => {
    if (item.key === 'engines') return access.seesAny;
    if (item.key !== 'settings' || access.isAdmin || !access.ready) return true;
    return access.seesAny && item.to.startsWith('/organizations/');
  };
  return (
    <nav aria-label="Main navigation" className="shell-nav">
      <ul role="list">
        {navItems(pathname, recall, remembered)
          .filter(offered)
          .map((item) => (
            <li key={item.key}>
              <Link
                to={item.to}
                reloadDocument={item.key === 'docs'}
                aria-current={item.current ? 'page' : undefined}
                onClick={onNavigate}
              >
                {item.label}
                {item.key === 'workspaces' && <ActiveRunBadge {...badgeScope(pathname)} />}
              </Link>
            </li>
          ))}
      </ul>
    </nav>
  );
}
