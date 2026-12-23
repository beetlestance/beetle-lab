import { ProvisionError } from '../types.js';
import type { ImageNames, ProvisionRequest } from '../types.js';

/**
 * Decision 040: image references locate images; the recorded image IDs identify them. The
 * request digest still covers the references the installation was set up with, so a later
 * run rebuilds the request with those (`recorded`) and inspects the current ones.
 */
const reference = /^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,255}$/u;
export const validReference = (value: unknown): value is string => typeof value === 'string' && reference.test(value);
function valid(condition: unknown): asserts condition {
  if (!condition) throw new ProvisionError('recovery_required');
}
export function requestImages(r: ProvisionRequest): ImageNames {
  return Object.freeze({
    agent: r.agentImage,
    engine: r.engineImage,
    ...(r.exportEngine ? { export: r.exportEngine.image } : {}),
  });
}
export function withImages(r: ProvisionRequest, names: ImageNames): ProvisionRequest {
  valid(Boolean(r.exportEngine) === (names.export !== undefined));
  return {
    ...r,
    agentImage: names.agent,
    engineImage: names.engine,
    ...(r.exportEngine && names.export !== undefined
      ? { exportEngine: { ...r.exportEngine, image: names.export } }
      : {}),
  };
}
/** The selector's `imageNames`, written at setup and at each upgrade: the references the request digest was recorded with. */
export interface RecordedImages {
  readonly version: 1;
  readonly recorded: ImageNames;
}
export function captureRecordedImages(value: unknown): RecordedImages {
  valid(value !== null && typeof value === 'object' && !Array.isArray(value));
  const v = value as Record<string, unknown>;
  valid(Object.keys(v).sort().join(',') === 'recorded,version' && v.version === 1);
  return Object.freeze({ version: 1, recorded: captureNames(v.recorded) });
}
export function captureNames(value: unknown): ImageNames {
  valid(value !== null && typeof value === 'object' && !Array.isArray(value));
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v).sort().join(',');
  valid(keys === 'agent,engine' || keys === 'agent,engine,export');
  valid(validReference(v.agent) && validReference(v.engine));
  if (Object.hasOwn(v, 'export')) valid(validReference(v.export));
  return Object.freeze({
    agent: v.agent,
    engine: v.engine,
    ...(Object.hasOwn(v, 'export') ? { export: v.export as string } : {}),
  });
}
/** Per role. Three roles give at most 13,824 combinations, each one hash of a small request. */
const most = 24;
/** Where releases are published: the likely name of an image Docker has lost, when this run names another one. */
const PUBLISHED = 'ghcr.io/beetlestance/beetle-lab';
export interface ImageCandidates {
  readonly agent: string[];
  readonly engine: string[];
  readonly export?: string[];
}
function parts(name: string): { repository: string; tag?: string; digest?: string } {
  const [named = '', imageDigest] = name.split('@');
  const colon = named.indexOf(':', named.lastIndexOf('/') + 1);
  return {
    repository: colon < 0 ? named : named.slice(0, colon),
    ...(colon < 0 ? {} : { tag: named.slice(colon + 1) }),
    ...(imageDigest === undefined ? {} : { digest: imageDigest }),
  };
}
/**
 * One image has several spellings: `name:tag`, `name@digest` and `name:tag@digest`. Docker keeps only the
 * ones it was pulled by, and none once it is pruned, so the spelling the installation was set up with is
 * rebuilt from what is known: `held` (Docker's names for the pinned image), `given` (this run's reference),
 * the pinned `ids` (the digest itself on the containerd image store) and the tags of the `installed`
 * release. Guesses are harmless: only one that reproduces the recorded request digest is ever used.
 */
export function spellings(input: {
  role: keyof ImageNames;
  held: readonly string[];
  given: string;
  ids: readonly string[];
  installed?: string | undefined;
}): string[] {
  const known = [...(input.held.length ? input.held : [PUBLISHED]), input.given].map(parts);
  const unique = (values: readonly (string | undefined)[]) => [
    ...new Set(values.filter((value) => value !== undefined)),
  ];
  const { installed } = input;
  const earlier = installed === undefined ? [] : [`${installed}-${input.role}`];
  if (installed !== undefined)
    earlier.push(...known.flatMap(({ tag }) => (tag ? [tag.replace(/\d+\.\d+\.\d+/u, installed)] : [])));
  const tags = unique([...known.map(({ tag }) => tag), ...earlier]);
  const digests = unique([...input.held.map((name) => parts(name).digest), ...input.ids]);
  const names = unique(known.map(({ repository }) => repository)).map((repository) => [
    ...digests.map((imageDigest) => `${repository}@${imageDigest}`),
    ...tags.flatMap((tag) => digests.map((imageDigest) => `${repository}:${tag}@${imageDigest}`)),
    ...tags.map((tag) => `${repository}:${tag}`),
  ]);
  // One name of each repository in turn, so that an alias with many tags cannot push out the others.
  const longest = Math.max(...names.map(({ length }) => length));
  const inTurn = Array.from({ length: longest }, (_, index) => names.map((list) => list[index])).flat();
  return unique([...input.held, input.given, ...inTurn])
    .filter(validReference)
    .slice(0, most);
}
/** Every combination of the candidate references per role, the first of each list first. */
export function combinations(candidates: ImageCandidates): ImageNames[] {
  const out: ImageNames[] = [];
  const exports = candidates.export === undefined ? [undefined] : candidates.export.slice(0, most);
  for (const agent of candidates.agent.slice(0, most))
    for (const engine of candidates.engine.slice(0, most))
      for (const exported of exports)
        out.push({ agent, engine, ...(exported !== undefined ? { export: exported } : {}) });
  return out;
}
