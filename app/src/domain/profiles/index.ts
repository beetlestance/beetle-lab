import { expect, ProfileError } from './frames.js';
import { summarizeCpu } from './cpu.js';
import { summarizeMemory } from './memory.js';
import type { ProfileSummary } from './frames.js';

export { PROFILE_LIMITS, ProfileError } from './frames.js';
export { summarizePprof } from './pprof.js';
export type ProfileKind = 'cpuProfile' | 'memoryProfile';
export type { ProfileFlame, ProfileSummary } from './frames.js';
/** Parses V8's `.cpuprofile` or `.heapprofile` within the limits, or says why it cannot. */
export function summarizeProfile(kind: ProfileKind, text: string): ProfileSummary {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new ProfileError('malformed');
  }
  expect(typeof value === 'object' && value !== null);
  return kind === 'cpuProfile' ? summarizeCpu(value) : summarizeMemory(value);
}
