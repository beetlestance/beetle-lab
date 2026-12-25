import { useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { Environment, ServiceAccount } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { Checkbox } from '../../components/Fields.js';
import { LoadingState } from '../../components/States.js';
import { useToast } from '../../components/Toast.js';
import { isProtected, typeText } from '../environments/useEnvironments.js';
import { useAccessAction } from './useAccessAction.js';

interface Choice {
  readonly environment: Environment;
  readonly organization: string;
}

/** Protected environments of every organisation, and any the account already has that is no longer protected. */
function useChoices(listed: readonly string[]) {
  const api = useApi();
  const organizations = useQuery({
    queryKey: [...queryKeys.organizations, 'protected-runs'],
    queryFn: ({ signal }) => readResult(api.listOrganizations({ query: { limit: 100 }, signal })),
  });
  const items = organizations.data?.items ?? [];
  const lists = useQueries({
    queries: items.map((organization) => ({
      queryKey: queryKeys.organizationEnvironments(organization.id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        readResult(api.listEnvironments({ params: { organizationId: organization.id }, signal })),
    })),
  });
  const choices: Choice[] = items.flatMap((organization, index) =>
    (lists[index]?.data?.items ?? [])
      .filter((environment) => isProtected(environment) || listed.includes(environment.id))
      .map((environment) => ({ environment, organization: organization.name })),
  );
  const loading = organizations.isPending || lists.some((list) => list.isPending);
  const failed = organizations.isError || lists.some((list) => list.isError);
  return { choices, loading, failed };
}

function limitText({ limits }: Environment): string {
  const { maxRequestsPerSecond: rate, maxDurationMs: longest } = limits;
  const rateText = rate === null ? 'no rate limit' : `at most ${rate.toLocaleString()} requests a second`;
  const durationText = longest === null ? 'no duration limit' : `at most ${Math.floor(longest / 1000)} s a run`;
  return `${rateText}, ${durationText}`;
}

function ChoiceRow({ choice, ticked, toggle }: { choice: Choice; ticked: boolean; toggle: () => void }) {
  const { environment, organization } = choice;
  const notes = [
    `${typeText[environment.type]}: ${limitText(environment)}`,
    environment.adminsOnly ? 'admins only, so a service account is still refused' : '',
    isProtected(environment) ? '' : 'no longer protected',
  ];
  return (
    <Checkbox
      label={`${organization} / ${environment.name}`}
      hint={notes.filter(Boolean).join('. ')}
      checked={ticked}
      onChange={toggle}
    />
  );
}

/** Decision 094: which protected environments one service account may run. */
export function ProtectedRuns({ account, onClose }: { account: ServiceAccount; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const action = useAccessAction([queryKeys.serviceAccounts], {
    conflict: 'The list changed since this window opened, so nothing was saved. Close it and open it again.',
  });
  // The list this dialog was opened with: the account may be read again while it is open.
  const [opened] = useState<readonly string[]>(account.protectedEnvironmentIds);
  const [ticked, setTicked] = useState<readonly string[]>(opened);
  const { choices, loading, failed } = useChoices(opened);
  const toggle = (id: string) =>
    setTicked((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  const save = () =>
    void action
      .run(() =>
        api.patchServiceAccount({
          params: { serviceAccountId: account.id },
          body: { protectedEnvironmentIds: [...ticked], expectedProtectedEnvironmentIds: [...opened] },
        }),
      )
      .then((done) => {
        if (!done) return;
        toast.show(`${account.name} is saved.`);
        onClose();
      });
  return (
    <Dialog
      title={`Protected runs by ${account.name}`}
      onClose={onClose}
      dismissible={!action.busy}
      description="Anyone who can edit suites, AI agents with an edit token included, then decides what CI sends to a ticked environment, and only that environment’s rate and duration limits cap it. It also needs Executor or higher in the workspace. Unticking one cancels this account’s unfinished runs there."
      actions={
        <>
          <Button variant="text" disabled={action.busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={loading || failed}
            loading={action.busy}
            loadingLabel="Saving…"
            onClick={save}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="access-form">
        {loading && <LoadingState variant="table" rows={2} label="Loading environments…" />}
        {failed && <Banner tone="danger">The environments could not be loaded.</Banner>}
        {!loading && !failed && choices.length === 0 && (
          <p className="access-note">There is no protected environment: a prod one, or stage with confirmation.</p>
        )}
        {choices.map((choice) => (
          <ChoiceRow
            key={choice.environment.id}
            choice={choice}
            ticked={ticked.includes(choice.environment.id)}
            toggle={() => toggle(choice.environment.id)}
          />
        ))}
        {action.failure && <Banner tone="danger">{action.failure}</Banner>}
      </div>
    </Dialog>
  );
}
