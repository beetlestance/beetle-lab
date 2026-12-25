import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import type { Organization } from '@beetle/contracts/api';
import type { EditorField } from '../../components/Editor.js';
import { useAccess } from '../../app/access.js';
import { useApi, readResult } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { useRememberedSettingsScope } from '../../app/settings-scope.js';
import { Button } from '../../components/Button.js';
import { useEditor } from '../../components/Editor.js';
import { addressFrom } from '../../components/EditorFields.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState, LoadingState } from '../../components/States.js';

/** Mirrors contracts/api/v2/common OrganizationName. */
const ORGANIZATION_NAME_MAX = 48;

function organizationFields(org?: Organization): EditorField[] {
  return [
    { name: 'name', label: 'Name', value: org?.name ?? '', maxLength: ORGANIZATION_NAME_MAX, counter: true },
    {
      name: 'slug',
      label: 'Address',
      value: org?.slug ?? '',
      pattern: '[a-z0-9]+(-[a-z0-9]+)*',
      mono: true,
      help: org
        ? 'Lower-case letters, digits and single hyphens. Changing it breaks links people saved.'
        : 'Lower-case letters, digits and single hyphens. Made from the name; edit it if you like.',
      conflict: (slug) => `${slug} is already used by another organization.`,
      ...(org ? {} : { derive: { from: 'name', transform: (name: string) => addressFrom(name) } }),
    },
  ];
}

function renamed(org: Organization, values: Readonly<Record<string, string>>, isAdmin: boolean) {
  if (!isAdmin) return { name: values.name! };
  // Omit an unchanged name so an organisation created before the 48-character limit can still change its slug.
  return { slug: values.slug!, ...(values.name!.trim() === org.name ? {} : { name: values.name! }) };
}

/**
 * Create and rename share one dialog. A created organization opens its overview, so the
 * header switcher is the only organization list the app needs.
 */
export function useOrganizationEditor() {
  const { isAdmin } = useAccess();
  const api = useApi();
  const client = useQueryClient();
  const editor = useEditor();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const refreshLists = () => client.invalidateQueries({ queryKey: queryKeys.organizations });
  function create() {
    let created: string | undefined;
    editor.open({
      title: 'New organization',
      description:
        'An organization groups workspaces. Its address is used in links; changing it later breaks links people saved.',
      submitLabel: 'Create organization',
      cancelLabel: 'Cancel',
      path: pathname,
      fields: organizationFields(),
      submit: async (values, requestId) => {
        const reply = await api.createOrganization({
          body: { requestId, scope: { kind: 'installation' }, name: values.name!, slug: values.slug! },
        });
        if (reply.ok) created = reply.value.id;
        return reply;
      },
      refresh: async () => {
        await refreshLists();
        if (created) void navigate(routes.organization(created));
      },
    });
  }
  function rename(org: Organization) {
    editor.open({
      title: 'Rename organization',
      path: pathname,
      // The address is unique in the installation, so only its Owner and Admins change it (decision 100).
      fields: organizationFields(org).filter((field) => isAdmin || field.name !== 'slug'),
      submit: (values, requestId) =>
        api.patchOrganization({
          params: { organizationId: org.id },
          body: {
            requestId,
            scope: { kind: 'installation' },
            ...renamed(org, values, isAdmin),
            expectedVersion: org.version,
          },
        }),
      refresh: () =>
        Promise.all([refreshLists(), client.invalidateQueries({ queryKey: queryKeys.organization(org.id) })]),
    });
  }
  return { create, rename, busy: editor.busy };
}

/**
 * `/` and `/workspaces` open an organization: the one in use this session if it still
 * exists, otherwise the first listed. With none, the first-run screen offers to create one.
 */
export function Home() {
  const api = useApi();
  const remembered = useRememberedSettingsScope().organizationId;
  const query = useQuery({
    queryKey: [...queryKeys.organizations, 'home'],
    // 100, not 20: a page filtered by access reads on only a bounded number of underlying pages.
    queryFn: ({ signal }) => readResult(api.listOrganizations({ query: { limit: 100 }, signal })),
  });
  return (
    <QueryState query={query} loading={<LoadingState variant="page" label="Opening your organization…" />}>
      {({ items }) => {
        const chosen = items.find((org) => org.id === remembered) ?? items[0];
        if (!chosen) return <FirstOrganization />;
        return <Navigate replace to={routes.organizationWorkspaces(chosen.id)} />;
      }}
    </QueryState>
  );
}

function FirstOrganization() {
  const editor = useOrganizationEditor();
  const { isAdmin, ready } = useAccess();
  if (!ready) return <LoadingState variant="page" label="Checking your access…" />;
  if (!isAdmin)
    return (
      <section className="content-section">
        <EmptyState headingLevel={1} title="No workspaces yet">
          You are signed in, but have no role yet. Ask an administrator of this Beetle Lab, or of your organization, to
          add you.
        </EmptyState>
      </section>
    );
  return (
    <section className="content-section">
      <EmptyState
        headingLevel={1}
        title="Create your first organization"
        actions={
          <Button variant="primary" disabled={editor.busy} onClick={editor.create}>
            Create organization
          </Button>
        }
      >
        An organization keeps one company or client’s workspaces, suites and runs together. You can add more later from
        the organization menu in the header.
      </EmptyState>
    </section>
  );
}
