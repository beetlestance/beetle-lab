// The bundler inlines these fields at build time, so the installer knows the release it ships in.
import { beetle, version } from '../../../package.json';

const releaseName = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,32})?$/u;
/** Whether a value can be a recorded release name. */
export const validRelease = (value: unknown): value is string => typeof value === 'string' && releaseName.test(value);
function required(value: unknown): string {
  if (!validRelease(value)) throw new TypeError('Invalid release identity');
  return value;
}
/**
 * The release this installer ships in and the one release it upgrades from (root
 * `package.json`: `version` and `beetle.upgradesFrom`). An installation records the
 * release that installed or last upgraded it in its selector.
 */
export const releaseIdentity = Object.freeze({
  release: required(version),
  upgradesFrom: required(beetle.upgradesFrom),
});

/**
 * `setup upgrade` accepts an installation of this release (images rebuilt within it) or of
 * the one predecessor. An installation from before releases were recorded (2.0.2 and older)
 * has no name; its schemas decide, as the cold inspection already checks them.
 */
export function releaseBlockers(installed: string | undefined, identity = releaseIdentity): string[] {
  if (installed === undefined || installed === identity.release || installed === identity.upgradesFrom) return [];
  return ['release_not_supported'];
}
