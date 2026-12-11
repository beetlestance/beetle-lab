import { hash, captureRoleIndex, object } from './descriptors.js';
import { releaseTag } from './value.js';
import type { RegistryPlan, RegistryImage } from './value.js';
export interface RegistryCommands {
  raw(args: readonly string[]): Promise<Buffer>;
  command(args: readonly string[]): Promise<void>;
}
async function tags(tool: RegistryCommands, repository: string): Promise<readonly string[]> {
  const raw = await tool.raw(['tag', 'ls', repository, '--format', '{{json .Tags}}']);
  const value: unknown = JSON.parse(raw.toString('utf8'));
  if (
    !Array.isArray(value) ||
    value.length > 4096 ||
    !value.every((tag) => typeof tag === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(tag))
  )
    throw Error('Incomplete registry tag inventory');
  return value as string[];
}
async function verify(
  tool: RegistryCommands,
  reference: string,
  image: RegistryImage,
  plan: RegistryPlan,
): Promise<void> {
  const raw = await tool.raw(['manifest', 'get', reference, '--format', 'raw-body']);
  if (raw.length !== image.index.size || hash(raw) !== image.index.digest)
    throw Error('Remote registry digest conflict');
  captureRoleIndex(raw, image.platforms);
  const annotations = object(object(JSON.parse(raw.toString('utf8'))).annotations);
  if (
    annotations['org.opencontainers.image.revision'] !== plan.revision ||
    annotations['dev.beetlestance.sources'] !== plan.sources.url ||
    annotations['org.opencontainers.image.documentation'] !==
      `https://github.com/beetlestance/beetle-lab/releases/tag/${releaseTag(plan)}`
  )
    throw Error('Registry index source annotation mismatch');
}
/** Read-only preflight. Unknown availability/auth errors never mean 'absent'. */
export async function preflightRegistry(tool: RegistryCommands, plan: RegistryPlan): Promise<void> {
  const existing = await tags(tool, plan.repository);
  for (const image of plan.images)
    if (existing.includes(image.tag)) await verify(tool, `${plan.repository}:${image.tag}`, image, plan);
}
/** The workflow serializes this namespace. All installations use immutable digests.
 * An unrelated registry administrator remains capable of changing tags externally. */
export async function publishRegistry(tool: RegistryCommands, plan: RegistryPlan, layout: string): Promise<void> {
  for (const image of plan.images) {
    const local = `ocidir://${layout}@${image.index.digest}`;
    await verify(tool, local, image, plan);
    await tool.command(['image', 'copy', '--force-recursive', local, `${plan.repository}@${image.index.digest}`]);
    await verify(tool, `${plan.repository}@${image.index.digest}`, image, plan);
  }
  for (const image of plan.images) {
    const reference = `${plan.repository}:${image.tag}`;
    if ((await tags(tool, plan.repository)).includes(image.tag)) await verify(tool, reference, image, plan);
    else await tool.command(['image', 'copy', `${plan.repository}@${image.index.digest}`, reference]);
    await verify(tool, reference, image, plan);
  }
  // Final batch readback precedes any installer environment publication.
  await verifyPublishedRegistry(tool, plan);
}
export async function verifyPublishedRegistry(tool: RegistryCommands, plan: RegistryPlan): Promise<void> {
  for (const image of plan.images) await verify(tool, `${plan.repository}@${image.index.digest}`, image, plan);
}
export interface PromotionTags {
  version: string;
  line: string;
}
/** Role-scoped version tags: all six roles share one repository, so each tag carries its role. */
export function promotionTags(image: RegistryImage, version: PromotionTags) {
  return {
    fixed: `${version.version}-${image.role}`,
    floating: [`${version.line}-${image.role}`, `latest-${image.role}`],
  };
}
/** Read-only: an existing immutable `X.Y.Z-role` tag must already name the qualified index. */
export async function preflightPromotion(
  tool: RegistryCommands,
  plan: RegistryPlan,
  version: PromotionTags,
): Promise<readonly string[]> {
  const existing = await tags(tool, plan.repository);
  for (const image of plan.images) {
    const { fixed } = promotionTags(image, version);
    if (existing.includes(fixed)) await verify(tool, `${plan.repository}:${fixed}`, image, plan);
  }
  return existing;
}
/** Retags published indexes by digest without rebuilding. `X.Y.Z-role` is never moved;
 * `X.Y-role`/`latest-role` follow a first promotion only (a replay never moves them back).
 * Every written tag is read back against the qualified index digest. */
export async function promoteRegistry(
  tool: RegistryCommands,
  plan: RegistryPlan,
  version: PromotionTags,
  moveFloating = true,
): Promise<void> {
  const existing = await preflightPromotion(tool, plan, version);
  const selected = (image: RegistryImage) => {
    const { fixed, floating } = promotionTags(image, version);
    return { fixed, all: moveFloating ? [fixed, ...floating] : [fixed] };
  };
  for (const image of plan.images) {
    const { fixed, all } = selected(image);
    const source = `${plan.repository}@${image.index.digest}`;
    await verify(tool, source, image, plan);
    for (const tag of all) {
      if (tag !== fixed || !existing.includes(fixed))
        await tool.command(['image', 'copy', source, `${plan.repository}:${tag}`]);
      await verify(tool, `${plan.repository}:${tag}`, image, plan);
    }
  }
  // Final batch readback: every version tag resolves to its qualified index digest.
  for (const image of plan.images)
    for (const tag of selected(image).all) await verify(tool, `${plan.repository}:${tag}`, image, plan);
}
