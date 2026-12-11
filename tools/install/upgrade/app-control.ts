import { readUpgradeControl } from '../../../app/src/bootstrap/upgrade-control.js';
import { paths } from '../src/configuration.js';

/**
 * Whether the serving backend recorded this operation as activated in the app. The backend
 * owns the file and writes it atomically; the host only reads it, cold. A corrupt file is
 * refused rather than read as "not activated".
 */
export async function activatedInApp(root: string, operationId: string): Promise<boolean> {
  const control = await readUpgradeControl(paths(root).backendData);
  return control.activations.some((row) => row.operationId === operationId);
}
