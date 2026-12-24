import { decodeEndpointRows, decodeEndpointTotals } from './endpoint-rows.js';
import type { RunEndpointChart, WorkspaceScope } from './generated/types.js';

const same = (a: string, b: string | undefined) => a.toLowerCase() === b?.toLowerCase();
/** The reply is this attempt's, its windows are in order and every row is in the format. */
export function endpointChartMatches(
  value: RunEndpointChart,
  input: { readonly params: Readonly<Record<string, string | undefined>> },
  scope: WorkspaceScope,
): boolean {
  if (!same(value.id, input.params.runId) || !same(value.attemptId, input.params.attemptId)) return false;
  if (!same(value.scope.organizationId, scope.organizationId) || !same(value.scope.workspaceId, scope.workspaceId))
    return false;
  try {
    let previous = 0;
    for (const sample of value.samples ?? []) {
      if (sample.sequence <= previous) return false;
      previous = sample.sequence;
      decodeEndpointRows(sample.endpoints);
    }
    decodeEndpointTotals(value.totals ?? '');
    return true;
  } catch {
    return false;
  }
}
