import type { CapacityPolicyChange, CapacityPolicyReply, ClientResult } from '@beetle/contracts';

/** Private agent call: the live CPU/memory pool request, bound to the observed journal authority. */
export interface RunnerCapacityPolicyGateway {
  capacityPolicy(
    journalAuthority: string,
    change: CapacityPolicyChange,
    signal?: AbortSignal,
  ): Promise<ClientResult<CapacityPolicyReply>>;
}
/** Composition-owned: `unavailable` means no journal authority has been observed yet. */
export type RuntimePoolResult = ClientResult<CapacityPolicyReply> | { ok: false; error: { kind: 'unavailable' } };
export interface RuntimePoolAgent {
  request(change: CapacityPolicyChange, signal?: AbortSignal): Promise<RuntimePoolResult>;
  /** The CPU and memory the agent was last seen to admit runs against; undefined before it says. */
  adopted?(): CapacityPolicyChange['pool'] | undefined;
}
