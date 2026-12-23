import { statSync } from 'node:fs';
import type { UpgradeAction } from '../upgrade/index.js';
import { pullMissingImages } from '../src/image-pull.js';
import type { PullInput } from '../src/image-pull.js';
import { composeImages } from './options.js';
import type { composeOptions } from './options.js';

/**
 * Brings in the images this run inspects. Preparing an upgrade also starts the new backend for its health
 * check, so it needs that image before the backup; `status` and `rollback` need none. Setup is still root
 * here, without the capability to pass over file permissions, so it joins the socket's group first.
 */
export async function pullComposeImages(
  captured: Pick<ReturnType<typeof composeOptions>, 'options' | 'backendImage'>,
  action: UpgradeAction | undefined,
  input: PullInput,
): Promise<void> {
  if (action === 'status' || action === 'rollback') return;
  if (process.getuid?.() === 0) process.setgroups!([statSync(input.socketPath).gid]);
  const candidate = action === 'prepare' && captured.backendImage ? [captured.backendImage] : [];
  await pullMissingImages([...Object.values(composeImages(captured.options)), ...candidate], input);
}
