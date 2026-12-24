import { useMemo } from 'react';
import { EndpointPanel, historyEndpoints } from '../endpoints/index.js';
import type { LiveHistory } from './history.js';
import type { LiveFigures } from './model.js';
import type { RunPlan } from './plan.js';
import { Endpoints } from './Tables.js';

export function LiveEndpoints({
  history,
  plan,
  domain,
}: {
  history: LiveHistory;
  plan: RunPlan;
  domain: readonly [number, number];
}) {
  const data = useMemo(() => historyEndpoints(history), [history]);
  if (!data) return null;
  return (
    <EndpointPanel
      data={data}
      requests={plan.requests}
      domain={domain}
      note="The live chart shows the windows this page received, about one in two; the table counts every request."
    />
  );
}

/** An older agent follows the first six requests only. */
export function OlderEndpoints({ figures }: { figures: LiveFigures }) {
  return (
    <div>
      <Endpoints figures={figures} />
      <p className="live-note">
        Only the first requests of the suite are followed live. Update the agent to see every endpoint.
      </p>
    </div>
  );
}
