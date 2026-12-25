import { Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import type { SettingsScope } from '@beetle/contracts/api';
import { PageBoundary } from '../../app/PageBoundary.js';
import { shellScope } from '../../app/navigation.js';
import { PageTransition } from '../../components/NavigationMotion.js';
import { LoadingState } from '../../components/States.js';
import { initialView, settingsPresentation } from './presentation.js';
import { ScopeTabs } from './ScopeTabs.js';

/**
 * The persistent Settings frame for the installation and organization levels: the
 * heading and level tabs stay mounted while the level (and the installation's view)
 * below them dissolves. The workspace level lives in the workspace frame instead.
 */
export function SettingsFrame() {
  const { pathname, search } = useLocation();
  const { organizationId } = shellScope(pathname);
  const scope: SettingsScope = organizationId ? { kind: 'organization', organizationId } : { kind: 'installation' };
  const choose = scope.kind === 'installation' && new URLSearchParams(search).get('level') === 'organization';
  const { description } = settingsPresentation(scope.kind === 'installation', initialView(search));
  return (
    <div className="settings-page settings-frame">
      <header className="settings-header">
        <h1>Settings</h1>
        {!choose && <p>{description}</p>}
      </header>
      <ScopeTabs scope={scope} {...(choose ? { choose: 'organization' as const } : {})} />
      <PageBoundary resetKey={pathname + search}>
        <Suspense fallback={<LoadingState label="Loading settings…" variant="cards" rows={6} />}>
          <PageTransition motionKey={pathname + search}>
            <Outlet />
          </PageTransition>
        </Suspense>
      </PageBoundary>
    </div>
  );
}
