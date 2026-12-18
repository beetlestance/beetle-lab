import { STOPPED_RANGE_BYTES } from './hold.js';
import type { ArchiveLane } from './types.js';

/** The reply of one stopped archive range read: bytes of one held extent, as base64. */
export interface StoppedRange {
  readonly lane: ArchiveLane;
  readonly offset: number;
  readonly length: number;
  readonly data: string;
}
export const STOPPED_RANGE_REPLY_BYTES = Math.ceil((STOPPED_RANGE_BYTES * 4) / 3) + 256;
const lanes: readonly string[] = ['data', 'index', 'target'];

/** The request as the agent route accepts it: lane, offset and length, never more than one range. */
export function stoppedRangeQuery(input: {
  lane: unknown;
  offset: unknown;
  length: unknown;
}): { lane: ArchiveLane; offset: number; length: number } | null {
  const { lane, offset, length } = input;
  const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
  if (typeof lane !== 'string' || !lanes.includes(lane) || !whole(offset) || !whole(length)) return null;
  if (offset < 0 || length < 1 || length > STOPPED_RANGE_BYTES) return null;
  return { lane: lane as ArchiveLane, offset, length };
}

/** Checks a reply against the request that asked for it and returns the decoded bytes. */
export function captureStoppedRange(
  input: unknown,
  expected: { lane: ArchiveLane; offset: number; length: number },
): Uint8Array {
  const data = replyData(input, expected);
  const binary = atob(data);
  if (binary.length !== expected.length) throw new Error('Stopped range rejected');
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
function replyData(input: unknown, expected: { lane: ArchiveLane; offset: number; length: number }): string {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 4)
    throw new Error('Stopped range rejected');
  const reply = input as Record<string, unknown>;
  const same = reply.lane === expected.lane && reply.offset === expected.offset && reply.length === expected.length;
  if (!same || !base64(reply.data)) throw new Error('Stopped range rejected');
  return reply.data as string;
}
const base64 = (value: unknown) =>
  typeof value === 'string' && value.length <= STOPPED_RANGE_REPLY_BYTES && /^[A-Za-z0-9+/]*={0,2}$/.test(value);
