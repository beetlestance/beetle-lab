import { DeleteNamespace } from '../namespace-deletion/index.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router-dom';
import type { Workspace } from '@beetle/contracts/api';
import { useAccess } from '../../app/access.js';
import { useApi, readResult } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { Button, buttonClass } from '../../components/Button.js';
import { useEditor } from '../../components/Editor.js';
import { usePage, Pagination } from '../../components/Pagination.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { Table, Td } from '../../components/Table.js';
import {
  OrganizationFooter,
  useOrganizationOverview,
  WorkspaceLastRun,
  WorkspaceNow,
  WorkspaceRuns24h,
  WorkspaceSuites,
} from '../organization-overview/index.js';

const columns = [
  { key: 'workspace', label: 'Workspace' },
  { key: 'suites', label: 'Suites' },
  { key: 'runs24h', label: 'Runs, 24 hours' },
  { key: 'now', label: 'Right now' },
  { key: 'last', label: 'Last run' },
  { key: 'actions', label: <span className="sr-only">Actions</span> },
];

type Snapshot = ReturnType<typeof useOrganizationOverview>['data'];
type Edit = (workspace?: Workspace) => void;

/** Create/rename editor plus the refresh shared by edits and deletions. */
function useWorkspaceEditor(organizationId: string, organizationName: string) {
  const api = useApi();
  const client = useQueryClient();
  const editor = useEditor();
  const { pathname } = useLocation();
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.workspaces(organizationId) }),
      client.invalidateQueries({ queryKey: [...queryKeys.organization(organizationId), 'overview'] }),
      // Roles are read per workspace, so an organization's Admin has none in a new one until this is read again.
      client.invalidateQueries({ queryKey: queryKeys.accessMe }),
    ]);
  const nameField = (value: string) => ({
    name: 'name',
    label: 'Name',
    value,
    counter: true,
    conflict: (name: string) =>
      `${organizationName} already has a workspace called ${name.trim().normalize('NFKC').toLowerCase()}. Names ignore case.`,
  });
  const edit: Edit = (workspace) =>
    editor.open({
      path: pathname,
      ...(workspace
        ? { title: 'Rename workspace', fields: [nameField(workspace.name)] }
        : {
            title: `New workspace in ${organizationName}`,
            description:
              'A workspace holds suites, inputs, runs and its own settings. Retention and limits are set per workspace.',
            submitLabel: 'Create workspace',
            cancelLabel: 'Cancel',
            conflictField: 'name',
            fields: [nameField('')],
          }),
      submit: (values, requestId) => {
        const body = { requestId, scope: { kind: 'organization' as const, organizationId }, name: values.name! };
        return workspace
          ? api.patchWorkspace({
              params: { organizationId, workspaceId: workspace.id },
              body: { ...body, expectedVersion: workspace.version },
            })
          : api.createWorkspace({ params: { organizationId }, body });
      },
      refresh,
    });
  return { busy: editor.busy, edit, refresh };
}

function WorkspaceRows({
  admin,
  organizationId,
  items,
  snapshot,
  busy,
  edit,
  refresh,
}: {
  admin: boolean;
  organizationId: string;
  items: Workspace[];
  snapshot: Snapshot;
  busy: boolean;
  edit: Edit;
  refresh: () => Promise<unknown>;
}) {
  return (
    <Table caption="Workspaces" columns={admin ? columns : [columns[0]!]}>
      {items.map((workspace) => (
        <tr key={workspace.id}>
          <th scope="row">
            <Link to={routes.workspace(organizationId, workspace.id)}>{workspace.name}</Link>
          </th>
          {admin && (
            <>
              <Td data-label="Suites" className="organization-count">
                <WorkspaceSuites snapshot={snapshot} workspaceId={workspace.id} />
              </Td>
              <Td data-label="Runs, 24 hours" className="organization-count">
                <WorkspaceRuns24h snapshot={snapshot} workspaceId={workspace.id} />
              </Td>
              <Td data-label="Right now">
                <WorkspaceNow snapshot={snapshot} workspaceId={workspace.id} />
              </Td>
              <Td data-label="Last run">
                <WorkspaceLastRun snapshot={snapshot} workspaceId={workspace.id} />
              </Td>
              <Td className="organization-row-actions">
                <Button
                  size="sm"
                  variant="text"
                  disabled={busy}
                  aria-label={`Rename ${workspace.name}`}
                  onClick={() => edit(workspace)}
                >
                  Rename
                </Button>
                <DeleteNamespace target={{ kind: 'workspace', entity: workspace }} refresh={refresh} />
              </Td>
            </>
          )}
        </tr>
      ))}
    </Table>
  );
}

/**
 * Penpot "Organization" workspace table (+ Empty, Loading). Suites, 24-hour runs and
 * the running suite come from the organization snapshot's per-workspace summaries
 * (its first 100 workspaces, the same first page as this list), never from per-row
 * reads; rows the snapshot does not cover read Unknown. Create workspace heads the
 * table, so it is ready while the rows load; Organization settings sits below it.
 */
export function WorkspaceList({
  organizationId,
  organizationName,
}: {
  organizationId: string;
  organizationName: string;
}) {
  const api = useApi();
  const editor = useWorkspaceEditor(organizationId, organizationName);
  const { administers, ready } = useAccess();
  const manages = administers(organizationId);
  const page = usePage(queryKeys.workspaces(organizationId));
  const overview = useOrganizationOverview(organizationId);
  const snapshot = overview.isError ? undefined : overview.data;
  const query = useQuery({
    queryKey: queryKeys.workspacesPage(organizationId, page.cursor),
    queryFn: ({ signal }) => readResult(api.listWorkspaces({ params: { organizationId }, query: page.query, signal })),
  });
  return (
    <section className="organization-workspaces" aria-label="Workspaces">
      {manages && (
        <header className="overview-section-head organization-workspaces-head">
          <Button variant="primary" disabled={editor.busy} onClick={() => editor.edit()}>
            Create workspace
          </Button>
        </header>
      )}
      <QueryState query={query} loading={<LoadingState variant="table" rows={3} label="Loading workspaces…" />}>
        {(data) =>
          // An empty filtered page with a cursor is not the end of the list: keep its Next.
          !data.items.length && !page.cursor && !data.nextCursor ? (
            manages || !ready ? (
              <EmptyState
                compact
                title={`No workspaces in ${organizationName} yet`}
                actions={
                  <Link className={buttonClass('secondary', 'sm')} to={routes.organizationSettings(organizationId)}>
                    Organization settings
                  </Link>
                }
              >
                A workspace holds one team’s or service’s suites, inputs and runs. Create one to start writing suites.
              </EmptyState>
            ) : (
              <EmptyState compact title="You do not have access to any workspace here yet">
                You do not have access to any workspace yet. Ask an administrator to give you access.
              </EmptyState>
            )
          ) : (
            <>
              <WorkspaceRows
                admin={manages}
                organizationId={organizationId}
                items={data.items}
                snapshot={snapshot}
                {...editor}
              />
              <Pagination page={page} next={data.nextCursor} />
              {manages && <OrganizationFooter organizationId={organizationId} />}
            </>
          )
        }
      </QueryState>
    </section>
  );
}
