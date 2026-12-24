import type {
  CreateRunRequest,
  PreviewRunRequest,
  Suite,
  SuiteRevision,
  WorkspaceSettings,
} from '@beetle/contracts/api';
import { CANNOT_START_AS_PLANNED } from '@beetle/contracts/run-plan';
import { Banner } from '../../components/Banner.js';
import type { RunValues } from '../execution-request/index.js';
import { useRunPreview } from '../suite-environments/useRunPreview.js';
import { namedSizes, plannedLimits } from './planned.js';
import type { PlannedLimits } from './planned.js';
import type { useRecordings } from './RecordingChoice.js';
import type { StartEnvironment } from './useStartEnvironment.js';

/**
 * The limits of the run being started and whether its size refuses it. An environment changes the plan, so there the
 * server's preview judges; without one the dialog judges the saved revision with the server's own rule.
 */
export function useStartSize(input: {
  suite: Suite;
  revision: SuiteRevision | undefined;
  environment: StartEnvironment;
  runOn: CreateRunRequest['runOn'];
  settings: WorkspaceSettings;
  budget: RunValues['budget'];
  recordings: ReturnType<typeof useRecordings>;
  invalid: boolean;
}) {
  const { suite, revision, environment, settings, budget, recordings } = input;
  const limits: PlannedLimits = plannedLimits(revision, settings, budget, recordings.choice);
  const asked = environment.needed && environment.id ? environment.id : null;
  const sized = sizedRequest(input.invalid ? {} : namedSizes(settings, budget), recordings.chosen);
  const preview = useRunPreview(suite.scope, asked && revision!.id, asked, input.runOn, sized);
  const problems = environment.needed ? (preview.data?.sizeProblems ?? []) : limits.problems;
  return { limits, problems, blocked: problems.length > 0 || (asked !== null && preview.isFetching) };
}

/** What the preview judges the size with: only what the start request will name. */
function sizedRequest(
  budget: ReturnType<typeof namedSizes>,
  recordings: CreateRunRequest['recordings'],
): Pick<PreviewRunRequest, 'budget' | 'recordings'> {
  return { ...(Object.keys(budget).length ? { budget } : {}), ...(recordings ? { recordings } : {}) };
}

export function SizeVerdict({ size }: { size: ReturnType<typeof useStartSize> }) {
  const { problems, limits } = size;
  if (!problems.length) return limits.historyWarning ? <Banner tone="warning">{limits.historyWarning}</Banner> : null;
  return (
    <Banner tone="danger" title={CANNOT_START_AS_PLANNED}>
      <ul className="start-run-list">
        {problems.map((item) => (
          <li key={`${item.code} ${item.path}`}>{item.message}</li>
        ))}
      </ul>
    </Banner>
  );
}
