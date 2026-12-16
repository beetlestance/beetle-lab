import { validatePrimitive } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { WorkspaceRetirementPreview } from '@beetle/contracts/api';
import { immutableSnapshot, requireRule } from '../../domain/namespaces/index.js';
import type { NamespaceDeletionStore, RetirementPreviewQuery } from '../../ports/namespace-deletion.js';

/** What retiring a workspace removes (decision 056), read before the confirmation is sent. */
export async function getRetirementPreview(
  query: RetirementPreviewQuery,
  store: Pick<NamespaceDeletionStore, 'retirementPreview'>,
): Promise<WorkspaceRetirementPreview> {
  requireRule(validatePrimitive('uuid', query.organizationId).ok && validatePrimitive('uuid', query.workspaceId).ok);
  const checked = validateApi('WorkspaceRetirementPreview', await store.retirementPreview({ ...query }));
  if (!checked.ok) throw new Error('Invalid workspace retirement preview');
  return immutableSnapshot(checked.value);
}
