import { useMemo, useState } from 'react';
import { megabytesDown } from '@beetle/contracts/run-plan';
import type { Suite, SuiteRevision, WorkspaceSettings } from '@beetle/contracts/api';
import { Button } from '../../components/Button.js';
import { Select, TextInput } from '../../components/Fields.js';
import type { RunValues } from '../execution-request/index.js';
import { LoadShape } from './LoadShape.js';
import type { PlannedLimits } from './planned.js';
import { clock, planSummary } from './plan.js';
import type { FriendlyKey } from './budget.js';
import {
  budgetError,
  bytes,
  defaultBudget,
  friendly,
  friendlyValues,
  fromFriendly,
  limitText,
  sourceText,
  withUnit,
} from './budget.js';

/** Friendly budget text for this run. Only edited fields are converted back; the rest keep their exact API value. */
export function useBudgetDraft(values: RunValues) {
  const [text, setText] = useState(() => friendlyValues(values));
  const [edited, setEdited] = useState<ReadonlySet<FriendlyKey>>(new Set());
  const budget = { ...values.budget };
  for (const key of edited) budget[key] = fromFriendly(key, text[key]);
  const change = (key: FriendlyKey, value: string) => {
    setText({ ...text, [key]: value });
    setEdited(new Set([...edited, key]));
  };
  return { text, budget, change };
}
export function RevisionSelect({
  suite,
  options,
  value,
  onChange,
}: {
  suite: Suite;
  options: readonly Pick<SuiteRevision, 'id' | 'ordinal' | 'message'>[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <Select label="Revision" value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((item) => (
        <option key={item.id} value={item.id}>
          {`Revision ${item.ordinal}${item.message ? `: ${item.message}` : ''}${item.id === suite.currentRevisionId ? ' (latest)' : ''}`}
        </option>
      ))}
    </Select>
  );
}
export function BudgetFacts({
  settings,
  workspaceName,
  changing,
  change,
  target,
  revision,
  limits,
}: {
  settings: WorkspaceSettings;
  workspaceName: string;
  changing: boolean;
  change: () => void;
  target: string | null;
  revision: SuiteRevision | undefined;
  limits: PlannedLimits;
}) {
  const total = useMemo(() => (revision ? planSummary(revision.config).totalMs : null), [revision]);
  return (
    <dl className="start-run-facts">
      <dt>Length</dt>
      <dd>{lengthText(total, limits.timeoutMs.value)}</dd>
      <dt>Limits</dt>
      <dd>
        {outputText(limits.outputBytes)}; {timeText(limits.timeoutMs)}.{' '}
        {changing ? (
          'What you type is for this run only. Settings stay as they are.'
        ) : (
          <>
            {defaultBudget(settings).pids.toLocaleString('en-US')} processes, {sourceText(settings, workspaceName)}.{' '}
            <Button variant="text" size="sm" onClick={change}>
              Change for this run
            </Button>
          </>
        )}
      </dd>
      <dt>CPU and memory</dt>
      <dd>Sized by Beetle from this suite’s recent runs and load plan, within the organization’s capacity.</dd>
      <dt>Target</dt>
      <dd className="number">{target ?? (revision?.environments ? 'Set by the environment' : 'Unknown')}</dd>
    </dl>
  );
}
export function BudgetFields({
  settings,
  text,
  change,
}: {
  settings: WorkspaceSettings;
  text: Record<FriendlyKey, string>;
  change: (key: FriendlyKey, value: string) => void;
}) {
  const ranges = settings.effective.runDefaults.budget;
  const errors = budgetErrors(settings, text);
  return (
    <div className="start-run-budget">
      {friendly.map((field) => (
        <TextInput
          key={field.key}
          label={`${field.label}, up to ${withUnit(field.key, ranges[field.key].allowedRange.maximum)}`}
          inputMode="decimal"
          required
          maxLength={16}
          value={text[field.key]}
          error={errors[field.key] ?? undefined}
          onChange={(event) => change(field.key, event.target.value)}
        />
      ))}
    </div>
  );
}
/** Per-field errors for the friendly budget text against the workspace's allowed ranges. */
export function budgetErrors(
  settings: WorkspaceSettings,
  text: Record<FriendlyKey, string>,
): Record<FriendlyKey, string | null> {
  const ranges = settings.effective.runDefaults.budget;
  const result = {} as Record<FriendlyKey, string | null>;
  for (const field of friendly)
    result[field.key] = budgetError(field.key, text[field.key], ranges[field.key].allowedRange);
  return result;
}
const origin = { you: 'set by you', plan: 'sized for this plan', settings: 'the default' };
const outputText = (limit: PlannedLimits['outputBytes']) =>
  `${limit.from === 'plan' ? megabytesDown(limit.value) : bytes(limit.value)} output, ${origin[limit.from]}`;
const timeText = (limit: PlannedLimits['timeoutMs']) => `${limitText(limit.value)} time limit, ${origin[limit.from]}`;
function lengthText(totalMs: number | null, limitMs: number): string {
  const limit = Number.isSafeInteger(limitMs) && limitMs > 0 ? limitText(limitMs) : null;
  if (totalMs === null) return `Depends on the target.${limit ? ` The run stops at the ${limit} limit.` : ''}`;
  if (!limit) return `${clock(totalMs)}.`;
  return totalMs <= limitMs
    ? `${clock(totalMs)}. Within the ${limit} limit.`
    : `${clock(totalMs)}. Longer than the ${limit} limit, so the run stops early.`;
}
export function Preview({ revision }: { revision: SuiteRevision }) {
  const plan = useMemo(() => planSummary(revision.config), [revision.config]);
  return (
    <div className="start-run-preview">
      <LoadShape plan={plan} compact />
    </div>
  );
}
