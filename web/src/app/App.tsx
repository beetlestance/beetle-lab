import { lazy, Suspense, useEffect, useState } from 'react';
import { QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, Route, Routes, useParams, useLocation } from 'react-router-dom';
import type { ApiClient, InputTransferClient } from '@beetle/contracts/api';
import { ApiContext, InputTransferContext, readResult, useApi } from './api.js';
import { SessionContext, writableSession } from './session.js';
import { AccessProvider } from './access.js';
import type { SessionAccess } from './session.js';
import { createQueryClient, queryKeys } from './queries.js';
import { routes, validId } from './routes.js';
import { PageBoundary } from './PageBoundary.js';
import { EditorProvider } from '../components/Editor.js';
import { LoadingState } from '../components/States.js';
import { NotFound } from '../components/NotFound.js';
import { ToastProvider } from '../components/Toast.js';
import { PageTransition } from '../components/NavigationMotion.js';
import { AppShell } from './shell/AppShell.js';
import { WorkspaceFrame } from './shell/WorkspaceFrame.js';
import { createNavMemory, NavMemoryContext } from './nav-memory.js';
import { surfaceKey } from './navigation.js';
import { useScopeRetention } from './scope-retention.js';
import { useScrollRestoration } from './scroll-restoration.js';
import { UpgradeWatch } from '../features/upgrade/watch.js';
import { StorageStallWatch } from '../features/storage-stall/watch.js';
import { CommandPalette, useCommandNavigation } from '../features/command-search/index.js';
import type { WorkspaceView } from '../features/workspaces/index.js';

const MyLocalValues = lazy(() =>
  import('../features/environments/MyLocalValues.js').then((module) => ({ default: module.MyLocalValues })),
);
const OrganizationEnvironments = lazy(() =>
  import('../features/environments/OrganizationEnvironments.js').then((module) => ({
    default: module.OrganizationEnvironments,
  })),
);
const Members = lazy(() => import('../features/members/index.js').then((module) => ({ default: module.Members })));
const Home = lazy(() => import('../features/organizations/index.js').then((module) => ({ default: module.Home })));
const OrganizationScope = lazy(() =>
  import('../features/workspaces/index.js').then((module) => ({ default: module.OrganizationScope })),
);
const WorkspaceSection = lazy(() =>
  import('../features/workspaces/index.js').then((module) => ({ default: module.WorkspaceSection })),
);
const SettingsFrame = lazy(() =>
  import('../features/settings/index.js').then((module) => ({ default: module.SettingsFrame })),
);

const RunComparison = lazy(() =>
  import('../features/runs/comparison/index.js').then((module) => ({ default: module.RunComparison })),
);
const Runs = lazy(() => import('../features/runs/index.js').then((module) => ({ default: module.Runs })));
const Suites = lazy(() => import('../features/suites/index.js').then((module) => ({ default: module.Suites })));
const Settings = lazy(() => import('../features/settings/index.js').then((module) => ({ default: module.Settings })));
const Engines = lazy(() => import('../features/engines/index.js').then((module) => ({ default: module.Engines })));
const SuiteScript = lazy(() =>
  import('../features/suite-script/index.js').then((module) => ({ default: module.SuiteScript })),
);
const MyTokens = lazy(() =>
  import('../features/profile-tokens/index.js').then((module) => ({ default: module.MyTokens })),
);
const MyAgents = lazy(() => import('../features/agents/index.js').then((module) => ({ default: module.MyAgents })));
const Connect = lazy(() => import('../features/connect/index.js').then((module) => ({ default: module.Connect })));
const Reference = lazy(() =>
  import('../features/reference/index.js').then((module) => ({ default: module.Reference })),
);

/** Router is supplied by the host: BrowserRouter in production, MemoryRouter in tests. */
export function App({
  apiClient,
  inputTransfers,
  session = writableSession,
}: {
  apiClient: ApiClient;
  inputTransfers?: InputTransferClient;
  session?: SessionAccess | undefined;
}) {
  const [client] = useState(createQueryClient);
  const [memory] = useState(createNavMemory);
  const commands = useCommandNavigation();
  const location = useLocation();
  return (
    <ApiContext.Provider value={apiClient}>
      <UpgradeWatch>
        <StorageStallWatch>
          <SessionContext.Provider value={session}>
            <InputTransferContext.Provider value={inputTransfers ?? null}>
              <QueryClientProvider client={client}>
                <AccessProvider>
                  <div inert={commands.visible} aria-hidden={commands.visible || undefined}>
                    <ToastProvider>
                      {/* Outside the shell: the header's organization menu opens the same editor. */}
                      <EditorProvider>
                        <NavMemoryContext.Provider value={memory}>
                          <AppShell onSearch={commands.show}>
                            <Surface />
                          </AppShell>
                        </NavMemoryContext.Provider>
                      </EditorProvider>
                    </ToastProvider>
                  </div>
                  {commands.visible && <CommandPalette pathname={location.pathname} close={commands.close} />}
                </AccessProvider>
              </QueryClientProvider>
            </InputTransferContext.Provider>
          </SessionContext.Provider>
        </StorageStallWatch>
      </UpgradeWatch>
    </ApiContext.Provider>
  );
}
/**
 * The shell's swapped surface. A frame (a workspace, Settings) is one surface: its own
 * heading and tabs stay mounted and only its outlet dissolves. Navigations are React
 * transitions, so a lazy page keeps the previous one visible until it is ready.
 */
function Surface() {
  const { pathname } = useLocation();
  useScopeRetention(pathname);
  useScrollRestoration();
  return (
    <PageBoundary resetKey={pathname}>
      <Suspense fallback={<LoadingState label="Loading view…" />}>
        <PageTransition motionKey={surfaceKey(pathname)}>
          <AppRoutes />
        </PageTransition>
      </Suspense>
    </PageBoundary>
  );
}

/** The route table. Every URL comes from routes.ts; each feature owns its page component. */
function AppRoutes() {
  return (
    <Routes>
      <Route path={routes.reference} element={<Reference />} />
      <Route path={routes.engines} element={<Engines />} />
      <Route path={routes.profileTokens} element={<MyTokens />} />
      <Route path={routes.profileAgents} element={<MyAgents />} />
      <Route path={routes.profileLocalValues} element={<MyLocalValues />} />
      <Route path={routes.organizationEnvironmentsPattern} element={<OrganizationEnvironmentsRoute />} />
      <Route path={routes.organizationMembersPattern} element={<MembersRoute />} />
      <Route path={routes.connect} element={<Connect />} />
      <Route path={routes.comparisonPattern} element={<ComparisonRoute />} />
      <Route path={routes.suiteScriptPattern} element={<SuiteScriptRoute />} />
      <Route element={<SettingsFrame />}>
        <Route
          path={routes.settings}
          element={<Settings key="installation" framed scope={{ kind: 'installation' }} />}
        />
        <Route path={routes.organizationSettingsPattern} element={<SettingsRoute />} />
      </Route>
      <Route path={routes.workspaces} element={<Home />} />
      <Route path={routes.organizationWorkspacesPattern} element={<ScopeRoute />} />
      <Route path={routes.organizations} element={<Home />} />
      <Route path={routes.organizationPattern} element={<OrganizationLanding />} />
      {/* The workspace frame (heading and section tabs) stays mounted across its sections. */}
      <Route path={routes.workspacePattern} element={<WorkspaceFrameRoute />}>
        <Route index element={<WorkspaceLanding />} />
        <Route path="overview" element={<SectionRoute view="overview" />} />
        <Route path="suites" element={<SuitesRoute />} />
        <Route path="suites/:suiteId" element={<SuitesRoute />} />
        <Route path="runs" element={<RunsRoute />} />
        <Route path="runs/:runId" element={<RunsRoute />} />
        <Route path="inputs" element={<SectionRoute view="inputs" />} />
        <Route path="inputs/:inputId" element={<SectionRoute view="inputs" />} />
        <Route path="environments" element={<SectionRoute view="environments" />} />
        <Route path="exports" element={<SectionRoute view="exports" />} />
        <Route path="settings" element={<SectionRoute view="settings" />} />
        <Route path="access" element={<SectionRoute view="access" />} />
        <Route path="*" element={<InvalidRoute />} />
      </Route>
      <Route path="*" element={<InvalidRoute />} />
    </Routes>
  );
}

/** Every route UUID, the section's own included, is validated before the frame reads anything. */
function WorkspaceFrameRoute() {
  const params = useParams();
  const { organizationId, workspaceId } = params;
  if (!validId(organizationId) || !validId(workspaceId) || !Object.values(params).every(validId))
    return <InvalidRoute />;
  return (
    <WorkspaceFrame
      key={`${organizationId}/${workspaceId}`}
      organizationId={organizationId}
      workspaceId={workspaceId}
    />
  );
}

function SectionRoute({ view }: { view: WorkspaceView }) {
  const { organizationId, workspaceId, inputId } = useParams();
  if (!validId(organizationId) || !validId(workspaceId) || (inputId !== undefined && !validId(inputId)))
    return <InvalidRoute />;
  return (
    <WorkspaceSection
      key={`${view}/${inputId ?? ''}`}
      organizationId={organizationId}
      workspaceId={workspaceId}
      view={view}
      inputId={inputId}
    />
  );
}

function OrganizationEnvironmentsRoute() {
  const { organizationId } = useParams();
  if (!validId(organizationId)) return <InvalidRoute />;
  return <OrganizationEnvironments key={organizationId} organizationId={organizationId} />;
}
function MembersRoute() {
  const { organizationId } = useParams();
  if (!validId(organizationId)) return <InvalidRoute />;
  return <Members key={organizationId} organizationId={organizationId} />;
}
function ScopeRoute() {
  const { organizationId } = useParams();
  if (!validId(organizationId)) return <InvalidRoute />;
  return <OrganizationScope key={organizationId} organizationId={organizationId} />;
}
/** The bare organization address opens its workspace list; the app has one Overview, the workspace tab. */
function OrganizationLanding() {
  const { organizationId } = useParams();
  const { search, hash } = useLocation();
  if (!validId(organizationId)) return <InvalidRoute />;
  return <Navigate replace to={`${routes.organizationWorkspaces(organizationId)}${search}${hash}`} />;
}
/** The bare workspace address opens the workspace on Suites; its Overview has its own address. */
function WorkspaceLanding() {
  const { organizationId, workspaceId } = useParams();
  const { search, hash } = useLocation();
  if (!validId(organizationId) || !validId(workspaceId)) return <InvalidRoute />;
  return <Navigate replace to={`${routes.suites(organizationId, workspaceId)}${search}${hash}`} />;
}
function InvalidRoute() {
  return (
    <NotFound reason="This address is not valid." back={{ to: routes.organizations, label: 'Back to workspaces' }} />
  );
}

/** Organization settings; a workspace's settings are a section inside its workspace. */
function SettingsRoute() {
  const { organizationId } = useParams();
  if (!validId(organizationId)) return <InvalidRoute />;
  const scope = { kind: 'organization' as const, organizationId };
  return <Settings key={JSON.stringify(scope)} framed scope={scope} />;
}

function SuitesRoute() {
  const { organizationId, workspaceId, suiteId } = useParams();
  if (!validId(organizationId) || !validId(workspaceId) || (suiteId !== undefined && !validId(suiteId)))
    return <InvalidRoute />;
  return (
    <Suites
      key={`${organizationId}/${workspaceId}/${suiteId ?? ''}`}
      organizationId={organizationId}
      workspaceId={workspaceId}
      {...(suiteId ? { suiteId } : {})}
    />
  );
}

function RunsRoute() {
  const { organizationId, workspaceId, runId } = useParams();
  if (!validId(organizationId) || !validId(workspaceId) || (runId !== undefined && !validId(runId)))
    return <InvalidRoute />;
  return (
    <Runs
      key={`${organizationId}/${workspaceId}/${runId ?? ''}`}
      organizationId={organizationId}
      workspaceId={workspaceId}
      {...(runId ? { runId } : {})}
    />
  );
}

function SuiteScriptRoute() {
  const { organizationId, workspaceId, suiteId, revisionId } = useParams();
  if (!validId(organizationId) || !validId(workspaceId) || !validId(suiteId) || !validId(revisionId))
    return <InvalidRoute />;
  return (
    <SuiteScript
      key={`${organizationId}/${workspaceId}/${suiteId}/${revisionId}`}
      organizationId={organizationId}
      workspaceId={workspaceId}
      suiteId={suiteId}
      revisionId={revisionId}
    />
  );
}

function ComparisonRoute() {
  const { organizationId, workspaceId } = useParams();
  if (!validId(organizationId) || !validId(workspaceId)) return <InvalidRoute />;
  return <ScopedComparison organizationId={organizationId} workspaceId={workspaceId} />;
}

/** Resolve the shell label on direct entry without gating comparison reads. */
function ScopedComparison({ organizationId, workspaceId }: { organizationId: string; workspaceId: string }) {
  const api = useApi();
  const client = useQueryClient();
  useQuery({
    queryKey: queryKeys.organization(organizationId),
    queryFn: ({ signal }) => readResult(api.getOrganization({ params: { organizationId }, signal })),
    refetchOnMount: false,
    refetchOnReconnect: false,
  });
  useEffect(
    () => () => {
      client.removeQueries({ queryKey: queryKeys.organization(organizationId), exact: true, type: 'inactive' });
    },
    [client, organizationId],
  );
  return <RunComparison organizationId={organizationId} workspaceId={workspaceId} />;
}
