import { encodeCanonicalJson } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { NamespaceBlockers } from '@beetle/contracts/api';
import { NamespaceBlockedError } from '../../ports/namespace-deletion.js';
import type {
  NamespaceDeletionCommand,
  NamespaceDeletionStore,
  NamespaceRefusalReason,
} from '../../ports/namespace-deletion.js';

/** Storage refusal codes that mean "busy" or "not empty", never a version or receipt conflict. */
const reasons: Readonly<Record<string, NamespaceRefusalReason>> = {
  organization_has_active_workspaces: 'active',
  namespace_unfinished: 'unfinished',
  namespace_not_empty: 'not_empty',
};
const expected: Readonly<Record<NamespaceRefusalReason, keyof NamespaceBlockers>> = {
  active: 'workspaces',
  unfinished: 'runs',
  not_empty: 'contents',
};
function refusalReason(error: unknown): NamespaceRefusalReason | undefined {
  if (error === null || typeof error !== 'object') return undefined;
  const code = Object.getOwnPropertyDescriptor(error, 'code');
  return code && 'value' in code && typeof code.value === 'string' && Object.hasOwn(reasons, code.value)
    ? reasons[code.value]
    : undefined;
}
export function checkedBlockers(value: unknown, reason: NamespaceRefusalReason): NamespaceBlockers {
  const checked = validateApi('NamespaceBlockers', JSON.parse(encodeCanonicalJson(value, 16384)) as unknown);
  if (!checked.ok || !(expected[reason] in checked.value)) throw new Error('Invalid namespace blockers');
  return checked.value;
}
/**
 * A busy/non-empty refusal names its blockers from one bounded scoped read. Any failure of
 * that read keeps the original refusal, so the reply never claims more than storage proved.
 */
export async function explainedRefusal(
  store: NamespaceDeletionStore,
  command: NamespaceDeletionCommand,
  error: unknown,
): Promise<never> {
  const reason = refusalReason(error);
  if (!reason) throw error;
  let blockers: NamespaceBlockers;
  try {
    const query = { kind: command.kind, id: command.id, scope: command.request.scope };
    blockers = checkedBlockers(await store.blockers(query), reason);
  } catch {
    throw error;
  }
  throw new NamespaceBlockedError(reason, blockers);
}
