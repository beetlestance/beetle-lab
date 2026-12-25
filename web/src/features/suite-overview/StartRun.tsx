import './start-run.css';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Suite, SuiteRevision, SuiteRevisionSummary, WorkspaceSettings } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { Checkbox, Select, TextInput } from '../../components/Fields.js';
import { QueryState } from '../../components/QueryState.js';
import type { RunValues } from '../execution-request/index.js';
import { captureRequest, initialValues, namedLimits } from '../execution-request/index.js';
import { useWriteLocked } from '../../app/access.js';
import { useSubmission } from '../runs/useSubmission.js';
import { RunOnSelect, useRunOn } from '../agents/index.js';
import { targetOf } from './details.js';
import { RecordingFields, useRecordings } from './RecordingChoice.js';
import { SizeVerdict, useStartSize } from './SizeVerdict.js';
import { EnvironmentChoice } from './EnvironmentChoice.js';
import { useStartEnvironment } from './useStartEnvironment.js';
import type { StartEnvironment } from './useStartEnvironment.js';
import { BudgetFacts, BudgetFields, budgetErrors, Preview, RevisionSelect, useBudgetDraft } from './StartFields.js';

type StartProps = {
  suite: Suite;
  workspaceName: string;
  revisions: readonly SuiteRevisionSummary[];
  initialRevisionId: string;
  close: () => void;
};
/**
 * Start run dialog: pick a saved revision, preview its plan, review the effective
 * budget (or change it for this run only), and submit through createRun. The
 * target is read-only because a run cannot override it.
 */
export function StartRun(props: StartProps) {
  const { suite, close } = props;
  const api = useApi();
  const client = useQueryClient();
  const { organizationId, workspaceId } = suite.scope;
  const settingsKey = queryKeys.workspaceSettings(organizationId, workspaceId);
  const settings = useQuery({
    queryKey: settingsKey,
    queryFn: ({ signal }) => readResult(api.getWorkspaceSettings({ params: { organizationId, workspaceId }, signal })),
  });
  useEffect(
    () => () => {
      void client.cancelQueries({ queryKey: settingsKey, type: 'inactive' });
      client.removeQueries({ queryKey: settingsKey, type: 'inactive' });
    },
    [client, organizationId, workspaceId],
  );
  return (
    <Dialog className="start-run-dialog" title={`Start ${suite.name}`} onClose={close}>
      {settings.data ? (
        <StartForm {...props} settings={settings.data} />
      ) : (
        <>
          <QueryState query={settings}>{() => null}</QueryState>
          <div className="dialog-actions">
            <Button variant="text" onClick={close}>
              Not now
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
}
/** The chosen revision, rejected if it belongs to another suite. */
function useSuiteRevision(suite: Suite, revisionId: string) {
  const api = useApi();
  const { organizationId, workspaceId } = suite.scope;
  return useQuery({
    queryKey: queryKeys.suiteRevision(organizationId, workspaceId, revisionId),
    queryFn: async ({ signal }) => {
      const result = await readResult(
        api.getSuiteRevision({ params: { organizationId, workspaceId, revisionId }, signal }),
      );
      if (result.suiteId !== suite.id) throw new Error('Revision belongs to another suite');
      return result;
    },
  });
}
function StartForm({
  suite,
  workspaceName,
  revisions,
  initialRevisionId,
  settings,
  close,
}: StartProps & { settings: WorkspaceSettings }) {
  const [revisionId, setRevisionId] = useState(initialRevisionId);
  const [values, setValues] = useState(() => initialValues(settings));
  const draft = useBudgetDraft(values);
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = useSubmission();
  const locked = submit.pending || submit.unknown;
  const revision = useSuiteRevision(suite, revisionId);
  const runOn = useRunOn(suite, !!revision.data?.environments);
  const environment = useStartEnvironment(suite, revision.data, runOn.choice, submit.message);
  const recordings = useRecordings(runConfig(revision.data, environment), snapshotType(environment));
  const options = withChosen(revisions, revision.data);
  const overBudget = changing && Object.values(budgetErrors(settings, draft.text)).some(Boolean);
  const size = useStartSize({
    ...{ suite, revision: revision.data, environment, runOn: runOn.choice, settings },
    ...{ budget: draft.budget, recordings, invalid: overBudget },
  });
  const ready = !overBudget && environment.ready && !size.blocked;
  function send() {
    if (locked || !revision.data || !ready) return;
    try {
      const run = { ...values, budget: draft.budget };
      const body = requestFor({ revision: revision.data, settings, values: run }, note, runOn.choice);
      runOn.remember();
      recordings.attach(body);
      environment.attach(body);
      setError(null);
      void submit.send(body);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Check the entered values.');
    }
  }
  return (
    <form
      className="start-run"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <fieldset disabled={locked}>
        <legend className="sr-only">Run settings</legend>
        <RevisionSelect suite={suite} options={options} value={revisionId} onChange={setRevisionId} />
        <QueryState query={revision}>{(saved) => <Preview revision={saved} />}</QueryState>
        <BudgetFacts
          settings={settings}
          revision={revision.data}
          limits={size.limits}
          workspaceName={workspaceName}
          changing={changing}
          change={() => setChanging(true)}
          target={targetFor(revision.data, environment)}
        />
        <EnvironmentChoice scope={suite.scope} start={environment} agents={runOn.items} />
        <RunOptions settings={settings} values={values} setValues={setValues} />
        <RunOnSelect runOn={runOn} />
        <RecordingFields recordings={recordings} />
        {changing && <BudgetFields settings={settings} text={draft.text} change={draft.change} />}
        <TextInput
          label="Note for this run (optional)"
          value={note}
          maxLength={1000}
          placeholder="For example: after the connection-pool fix"
          onChange={(event) => setNote(event.target.value)}
        />
      </fieldset>
      <SizeVerdict size={size} />
      <SubmitBar submit={submit} error={error} ready={ready && !!revision.data} close={close} />
    </form>
  );
}
/** The revisions to pick from, with the chosen one even when the list does not hold it. */
function withChosen(revisions: readonly SuiteRevisionSummary[], chosen: SuiteRevision | undefined) {
  return !chosen || revisions.some((item) => item.id === chosen.id) ? revisions : [chosen, ...revisions];
}
/** The request for this dialog's choices, with its own new request identifier. */
function requestFor(
  input: Omit<Parameters<typeof captureRequest>[0], 'requestId'>,
  note: string,
  runOn: ReturnType<typeof useRunOn>['choice'],
) {
  const body = namedLimits(captureRequest({ ...input, requestId: crypto.randomUUID() }), input.settings);
  if (note.trim()) body.note = note;
  if (runOn) body.runOn = runOn;
  return body;
}
/** In an environment the requests go to its address, not to the shared target. */
function targetFor(revision: SuiteRevision | undefined, environment: StartEnvironment): string | null {
  if (environment.needed) return environment.address;
  return revision ? targetOf(revision.config) : null;
}
function runConfig(revision: SuiteRevision | undefined, environment: StartEnvironment) {
  if (!revision || !environment.needed) return revision?.config;
  return { ...revision.config, target: environment.address ?? undefined };
}
/** The chosen environment's type; null for a suite without environments, nothing until one is chosen. */
function snapshotType(environment: StartEnvironment) {
  return environment.needed ? environment.environment?.type : null;
}
function RunOptions({
  settings,
  values,
  setValues,
}: {
  settings: WorkspaceSettings;
  values: RunValues;
  setValues: (values: RunValues) => void;
}) {
  const profiles = settings.effective.runDefaults.engineProfile.allowedValues;
  return (
    <>
      {profiles.length > 1 && (
        <Select
          label="Engine profile"
          value={values.profile}
          onChange={(event) => setValues({ ...values, profile: event.target.value })}
        >
          {profiles.map((profile) => (
            <option key={profile}>{profile}</option>
          ))}
        </Select>
      )}
      <Checkbox
        label="Run alone. Other runs wait until this one ends."
        checked={values.mode === 'isolated'}
        onChange={(event) => setValues({ ...values, mode: event.target.checked ? 'isolated' : 'parallel' })}
      />
    </>
  );
}
function SubmitBar({
  submit,
  error,
  ready,
  close,
}: {
  submit: ReturnType<typeof useSubmission>;
  error: string | null;
  ready: boolean;
  close: () => void;
}) {
  const locked = submit.pending || submit.unknown;
  const unauthorised = useWriteLocked();
  return (
    <>
      {(error || submit.message) && (
        <Banner
          tone="danger"
          actions={
            submit.unknown && (
              <Button size="sm" disabled={submit.pending} onClick={() => void submit.send()}>
                Replay original request
              </Button>
            )
          }
        >
          {error ?? submit.message}
        </Banner>
      )}
      <div className="dialog-actions">
        <Button variant="text" disabled={locked} onClick={close}>
          Not now
        </Button>
        <Button
          variant="primary"
          type="submit"
          loading={submit.pending}
          loadingLabel="Starting…"
          disabled={!ready || submit.unknown || unauthorised}
        >
          Start run
        </Button>
      </div>
    </>
  );
}
