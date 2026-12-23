/**
 * The parts of the protobuf wire format `profile.proto` uses. The bytes are the target's: every
 * length is checked against what holds it, and nothing here recurses.
 */
import { expect } from './frames.js';

export interface Field {
  readonly field: number;
  /** 0 is a number, 2 is bytes. Fixed-width fields are skipped; groups are refused. */
  readonly wire: number;
  /** The number, or the length of the bytes. */
  readonly value: number;
  /** Where the number or the bytes start and end. */
  readonly start: number;
  readonly end: number;
}
export interface Span {
  readonly start: number;
  readonly end: number;
}
const VARINT_BYTES = 10;

/** One base-128 number. Above 2^53 it is rounded, so callers that need it exact must refuse it. */
export function varint(bytes: Uint8Array, start: number, end: number): { value: number; end: number } {
  let value = 0;
  let scale = 1;
  for (let at = start; at < Math.min(end, start + VARINT_BYTES); at++) {
    const byte = bytes[at]!;
    value += (byte & 0x7f) * scale;
    if (byte < 0x80) return { value, end: at + 1 };
    scale *= 128;
  }
  return expect(false) as never;
}

/** A 64-bit number read exactly; only addresses need it. */
export function address(bytes: Uint8Array, { start, end }: Span): bigint {
  let value = 0n;
  for (let at = start; at < end; at++) value |= BigInt(bytes[at]! & 0x7f) << BigInt(7 * (at - start));
  return BigInt.asUintN(64, value);
}

/** Calls `visit` for each field of the message held in the span, in file order. */
export function fields(bytes: Uint8Array, { start, end }: Span, visit: (field: Field) => void): void {
  let at = start;
  while (at < end) {
    const tag = varint(bytes, at, end);
    const wire = tag.value % 8;
    const field = Math.floor(tag.value / 8);
    expect(field > 0);
    at = tag.end;
    if (wire === 0) {
      const number = varint(bytes, at, end);
      visit({ field, wire, value: number.value, start: at, end: number.end });
      at = number.end;
    } else if (wire === 2) {
      const length = varint(bytes, at, end);
      const from = length.end;
      expect(length.value <= end - from);
      at = from + length.value;
      visit({ field, wire, value: length.value, start: from, end: at });
    } else {
      expect(wire === 1 || wire === 5);
      at += wire === 1 ? 8 : 4;
      expect(at <= end);
    }
  }
}

/** A repeated number, packed or one field each; anything else is not this format. */
export function numbers(bytes: Uint8Array, item: Field, into: number[], maximum: number): void {
  const push = (value: number) => {
    expect(into.length < maximum, 'limit');
    expect(value <= Number.MAX_SAFE_INTEGER);
    into.push(value);
  };
  if (item.wire === 0) return push(item.value);
  let at = item.start;
  while (at < item.end) {
    const next = varint(bytes, at, item.end);
    push(next.value);
    at = next.end;
  }
}

/** A singular number field. */
export function number(item: Field): number {
  expect(item.wire === 0 && item.value <= Number.MAX_SAFE_INTEGER);
  return item.value;
}
