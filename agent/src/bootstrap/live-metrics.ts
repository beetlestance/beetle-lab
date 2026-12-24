import { createHash } from 'node:crypto';
import { createK6LiveApproval } from '@beetle/contracts/k6-live';
import type { Offer } from '@beetle/contracts';
import type { K6LiveApproval } from '@beetle/contracts/k6-live';
import type { K6MetricShape } from '@beetle/contracts/k6-metrics';
import { samplingIntervalMs } from '@beetle/contracts/run-plan';
import type { Catalog } from '../catalog/index.js';
import type { LaunchInput } from '../supervisor/index.js';

/** Installed k6 policy selects approval; frames and image-supplied declarations cannot. */
export function installedLiveMetricApproval(
  catalog: Catalog,
): (offer: Offer, input: LaunchInput) => K6LiveApproval | undefined {
  return (offer, input) => {
    // Frames arrive from a reporting engine; an engine with no report channel has none to approve.
    if (!input.plan.reporting) return undefined;
    const { engine, offer: validated } = catalog.preflight(offer);
    if (engine.manifest.engineId !== 'k6' || engine.profile.liveMetricMailbox !== true) return undefined;
    const { organizationId, workspaceId, attemptId, generation } = input.key;
    const config = validated.config as Record<string, unknown>;
    const intervalMs = samplingIntervalMs(config);
    return createK6LiveApproval({
      // The engine samples at the interval the plan needs, and frames are approved for that one.
      source: {
        ...(config as unknown as K6MetricShape),
        ...(intervalMs === null ? {} : { targetSampling: { intervalMs } }),
      },
      scope: { organizationId, workspaceId, attemptId, generation },
      assignment: { specDigest: input.plan.specDigest, intentDigest: validated.intentDigest },
      hash: (value) => createHash('sha256').update(value).digest('hex'),
    });
  };
}
