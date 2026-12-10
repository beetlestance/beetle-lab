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
export const sameImages = (a: ImageNames, b: ImageNames): boolean =>
  a.agent === b.agent && a.engine === b.engine && a.export === b.export;
/** The selector's `imageNames`: the references the request digest was recorded with. */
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
const most = 8;
/** Every combination of the candidate references per role, the first of each list first. */
export function combinations(candidates: { agent: string[]; engine: string[]; export?: string[] }): ImageNames[] {
  const out: ImageNames[] = [];
  const exports = candidates.export === undefined ? [undefined] : candidates.export.slice(0, most);
  for (const agent of candidates.agent.slice(0, most))
    for (const engine of candidates.engine.slice(0, most))
      for (const exported of exports)
        out.push({ agent, engine, ...(exported !== undefined ? { export: exported } : {}) });
  return out;
}
