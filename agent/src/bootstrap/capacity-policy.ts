import type {
  AdmissionCommand,
  AdmissionValue,
  CapacityPolicyChange,
  CapacityPolicyStatus,
  CapacityPolicyValue,
  PolicyReceipt,
  PoolConfiguration,
} from '../admission/index.js';
import { AgentHttpError } from '../transport/index.js';

type Admission = (input: AdmissionCommand) => Promise<AdmissionValue>;
export const POLICY_TICK_MS = 1000;

function policyValue(value: AdmissionValue): CapacityPolicyValue {
  if (value && typeof value === 'object' && 'policy' in value && 'configuration' in value) return value;
  throw new AgentHttpError(503, 'budget_unavailable', 'transport');
}
/**
 * Live CPU/memory pool policy. The journal decides and persists every request and adoption; this
 * owner only mirrors the last committed value for capabilities and polls while a request is pending.
 */
export class CapacityPolicyService {
  private current: CapacityPolicyValue;
  private issued = 0;
  private accepted = 0;
  private timer: NodeJS.Timeout | undefined;
  private ticking: Promise<void> | undefined;
  private closed = false;
  private constructor(
    private readonly admission: Admission,
    initial: CapacityPolicyValue,
    private readonly now: () => number,
    private readonly tickMs: number,
  ) {
    this.current = initial;
    this.schedule();
  }
  static async open(admission: Admission, now = Date.now, tickMs = POLICY_TICK_MS): Promise<CapacityPolicyService> {
    return new CapacityPolicyService(
      admission,
      policyValue(await admission({ kind: 'capacityPolicy', now: now() })),
      now,
      tickMs,
    );
  }
  configuration(): PoolConfiguration {
    return this.current.configuration;
  }
  status(): CapacityPolicyStatus {
    return this.current.policy;
  }
  async request(change: CapacityPolicyChange): Promise<{ receipt: PolicyReceipt; status: CapacityPolicyStatus }> {
    if (this.closed) throw new AgentHttpError(503, 'budget_unavailable', 'transport');
    const value = await this.call(change);
    if (!value.receipt) throw new AgentHttpError(503, 'budget_unavailable', 'transport');
    return { receipt: value.receipt, status: value.policy };
  }
  close(): Promise<void> {
    this.closed = true;
    this.stop();
    return this.ticking ?? Promise.resolve();
  }
  private async call(request?: CapacityPolicyChange): Promise<CapacityPolicyValue> {
    const sequence = ++this.issued;
    const value = policyValue(
      await this.admission({ kind: 'capacityPolicy', now: this.now(), ...(request ? { request } : {}) }),
    );
    // Journal commits are serial; a late reply never replaces a newer mirrored value.
    if (sequence > this.accepted) {
      this.accepted = sequence;
      this.current = value;
      this.schedule();
    }
    return value;
  }
  private schedule(): void {
    if (this.closed || !this.current.pending) return this.stop();
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref();
  }
  private tick(): void {
    if (this.ticking || this.closed) return;
    this.ticking = this.call()
      .then(
        () => undefined,
        () => undefined, // A failed tick retries; journal storage failure is reported by its own owner.
      )
      .finally(() => {
        this.ticking = undefined;
      });
  }
  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
