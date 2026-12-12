import type { onRequestAsyncHookHandler } from 'fastify';
import type { InputService } from '../../../../ports/input-service.js';
import type { UpgradeControls } from '../../../../application/installation-status/index.js';

export interface InputRouteOptions {
  readonly inputs: InputService;
  readonly authorize: onRequestAsyncHookHandler;
  readonly newId: () => string;
  /** The upgrade gate: while it is `draining`, `deleteInput` discards only an upload still staging. */
  readonly gate?: Pick<UpgradeControls, 'phase'>;
}
export interface InputHttp {
  /** Synchronously fences intake/aborts owned streams, then drains issued operations.
   * Bootstrap separately closes InputService; neither response close nor a deadline
   * proves native descriptor cleanup or metadata settlement.
   */
  close(): Promise<void>;
}
