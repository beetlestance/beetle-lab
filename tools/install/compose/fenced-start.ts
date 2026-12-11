import { join } from 'node:path';
import type { ProvisionContext, ProvisionRequest } from '../types.js';
import { ProvisionError, UpgradeBlockedError } from '../types.js';
import { upgradeInstallation } from '../upgrade/index.js';
import { activatedInApp } from '../upgrade/app-control.js';
import { readUpgradeReceipt } from '../upgrade/receipt.js';

export interface FencedStart {
  readonly home: string;
  readonly request: ProvisionRequest;
  readonly context: ProvisionContext;
}
/**
 * Ordinary setup under the host fence. The fenced stack starts only after a finished prepare
 * (`awaiting_activation`), so a serving backend under the fence always has one behind it. An
 * operation activated in the app is completed here: selector and receipt, as `setup upgrade
 * activate` would. Leases held by running services leave it for a later start; the backend
 * honours its own record meanwhile.
 */
export async function settleFencedStart(input: FencedStart): Promise<'awaiting_activation' | 'activated'> {
  const upgradeDirectory = join(input.home, 'upgrade');
  const receipt = await readUpgradeReceipt(upgradeDirectory);
  if (receipt?.phase !== 'awaiting_activation') throw new UpgradeBlockedError(['upgrade_incomplete']);
  if (!(await activatedInApp(input.request.root, receipt.operationId))) return 'awaiting_activation';
  try {
    await upgradeInstallation(
      {
        request: input.request,
        action: 'activate',
        upgradeDirectory,
        extras: [{ name: 'bootstrap.sqlite', path: join(input.home, 'bootstrap.sqlite') }],
      },
      input.context,
    );
  } catch (error) {
    if (error instanceof ProvisionError && error.code === 'conflict') return 'awaiting_activation';
    throw error;
  }
  return 'activated';
}
