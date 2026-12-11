import type { TargetUnit } from '@beetle/contracts/target-runtime';
import { compact, duration, exact, reading, significant } from '../live/format.js';

/** Shared live/result presentation; positive tiny readings must not become displayed zeroes. */
export function targetCardReading(
  card: { readonly normalized: boolean; readonly unit: string },
  value: number,
): string {
  const magnitude = Math.abs(value);
  if (magnitude >= 1e15 || (magnitude > 0 && magnitude < 0.001)) return withUnit(card, value.toExponential(2));
  if (!card.normalized) return compact(value);
  if (card.unit === 'MiB' || card.unit === 'MB') return binarySize(value * (card.unit === 'MiB' ? 1048576 : 1e6));
  if (card.unit === 'ms') return duration(value);
  return withUnit(card, card.unit === '%' ? oneDecimal(value) : reading(value));
}

function withUnit(card: { readonly normalized: boolean; readonly unit: string }, text: string): string {
  return !card.normalized || card.unit === 'count' ? text : card.unit === '%' ? `${text}%` : `${text} ${card.unit}`;
}

/** Percentages to at most one decimal: 4.7, 50, 0. */
function oneDecimal(value: number): string {
  return value.toFixed(1).replace(/\.0$/, '').replace(/^-0$/, '0');
}

const binary = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'] as const;

/** Byte counts in binary units to three significant digits: 51.8 MiB. */
export function binarySize(bytes: number): string {
  let value = bytes;
  let index = 0;
  while (Math.abs(value) >= 1024 && index < binary.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${significant(value)} ${binary[index]}`;
}

const memory: Partial<Record<TargetUnit, number>> = {
  bytes: 1,
  kibibytes: 1024,
  mebibytes: 1048576,
  kilobytes: 1000,
  megabytes: 1e6,
};
const time: Partial<Record<TargetUnit, number>> = {
  nanoseconds: 1e-6,
  microseconds: 1e-3,
  milliseconds: 1,
  seconds: 1000,
};

export interface TargetValueText {
  /** Rounded, unit-aware reading for prose and cards. */
  readonly text: string;
  /** The source value with grouping only, plus its declared unit, for titles and tables. */
  readonly exact: string;
}

/**
 * One target reading in its declared unit. Undeclared readings are never converted:
 * they are grouped and, when large, abbreviated (54.3 M) with the exact value kept alongside.
 */
export function targetValue(value: number, unit: TargetUnit | undefined): TargetValueText {
  const source = unit === undefined ? exact(value) : `${exact(value)} ${unit}`;
  return { text: declaredText(value, unit), exact: source };
}

function declaredText(value: number, unit: TargetUnit | undefined): string {
  if (unit === undefined) return compact(value);
  const bytes = memory[unit];
  if (bytes !== undefined) return binarySize(value * bytes);
  const milliseconds = time[unit];
  if (milliseconds !== undefined) return duration(value * milliseconds);
  if (unit === 'percent') return `${oneDecimal(value)}%`;
  if (unit === 'ratio') return `${oneDecimal(value * 100)}%`;
  return compact(value);
}

/** Signed difference in the same presentation; zero stays unsigned. */
export function signedTargetValue(value: number, unit: TargetUnit | undefined): TargetValueText {
  const base = targetValue(Math.abs(value), unit);
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return { text: `${sign}${base.text}`, exact: targetValue(value, unit).exact };
}
