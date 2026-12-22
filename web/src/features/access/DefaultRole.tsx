import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Select } from '../../components/Fields.js';
import { QueryState } from '../../components/QueryState.js';
import { useToast } from '../../components/Toast.js';
import { useAccessAction } from './useAccessAction.js';

type Role = 'none' | 'viewer';

/** "Default role for new users": nothing (the safe default) or Viewer in every workspace. */
export function DefaultRole() {
  const api = useApi();
  const query = useQuery({
    queryKey: queryKeys.accessSettings,
    queryFn: ({ signal }) => readResult(api.getAccessSettings({ signal })),
  });
  return (
    <section className="access-panel" aria-labelledby="default-role-title">
      <h2 id="default-role-title">Default role for new users</h2>
      <p>
        What a person may see the first time they sign in, before an administrator gives them anything. The safe default
        is nothing: they see no workspace until you grant one. Choose Viewer to let every signed-in person read every
        workspace (no changes); Members and Admins are always granted by hand.
      </p>
      <QueryState query={query}>{({ defaultRole }) => <DefaultRoleSelect value={defaultRole} />}</QueryState>
    </section>
  );
}

function DefaultRoleSelect({ value }: { value: Role }) {
  const api = useApi();
  const toast = useToast();
  const id = useId();
  const action = useAccessAction([queryKeys.accessSettings, queryKeys.accessMe]);
  const change = (defaultRole: Role) =>
    void action
      .run(() => api.patchAccessSettings({ body: { defaultRole } }))
      .then((done) => {
        if (done) toast.show(defaultRole === 'viewer' ? 'New users are Viewers everywhere.' : 'New users see nothing.');
      });
  return (
    <>
      <Select
        id={id}
        label="New users get"
        value={value}
        disabled={action.busy}
        onChange={(event) => change(event.target.value as Role)}
      >
        <option value="none">No access until granted (default)</option>
        <option value="viewer">Viewer in every workspace</option>
      </Select>
      {action.failure && <Banner tone="danger">{action.failure}</Banner>}
    </>
  );
}
