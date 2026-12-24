import type { Environment } from '@beetle/contracts/api';
import { Checkbox } from '../../components/Fields.js';
import type { Config } from '../suites/draft.js';
import { lastOne, limitsOf, runsIn, setRuns } from './part.js';
import type { Limit, PartDraft } from './part.js';

/** What of the shared setup runs in this environment. */
export function OnlyTicks({
  environment,
  environments,
  config,
  draft,
  change,
}: {
  environment: Environment;
  environments: readonly Environment[];
  config: Config;
  draft: PartDraft;
  change: (next: PartDraft) => void;
}) {
  const limits = limitsOf(config, draft, environments);
  if (!limits.length) return null;
  const note = (limit: Limit) => (limit.explicit ? ' — may write, so it runs only where ticked' : '');
  return (
    <fieldset className="suite-environment-requests">
      <legend>Runs in {environment.name}</legend>
      {limits.map((limit) => (
        <Checkbox
          key={`${limit.kind} ${limit.id}`}
          label={`${limit.label}${note(limit)}`}
          checked={runsIn(draft, limit, environment.id)}
          disabled={lastOne(draft, limit, environment.id)}
          onChange={(event) => change(setRuns(draft, limit, environment.id, event.target.checked))}
        />
      ))}
    </fieldset>
  );
}
