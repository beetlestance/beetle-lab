import { stop } from './failure.js';
import type { RuntimeLimits } from './types.js';

export const defaultLimits: Readonly<RuntimeLimits> = Object.freeze({
  responseProcessingBytes: 1_048_576,
  responseJsonNodes: 65_536,
  responseJsonDepth: 32,
  secretBytes: 65_536,
  aggregateSecretBytes: 1_048_576,
  requestTimeoutMs: 30_000,
});
export function runtimeLimits(input: Partial<RuntimeLimits> = {}): RuntimeLimits {
  const result = { ...defaultLimits, ...input };
  for (const [key, value] of Object.entries(result)) {
    const maximum = key === 'responseProcessingBytes' ? 8_388_608 : defaultLimits[key as keyof RuntimeLimits];
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) stop('invalid_limits');
  }
  return Object.freeze(result);
}
/** k6 runs these natively; a loop over each character of a body of some MiB takes seconds. */
const asciiRun = /[^\u0080-\uffff]+/g;
const escaped = /[^ !#-[\]-\ud7ff\ue000-\uffff]/g;
const quotedChars = 65_536;

/** Counts UTF-8 without allocating an encoded copy, including lone surrogate replacement. */
export function utf8Bytes(value: string, maximum = Infinity): number {
  // One character stays for each ASCII run, so surrogates it kept apart are not taken for a pair.
  const rest = value.replace(asciiRun, ' ');
  let bytes = value.length - rest.length;
  if (bytes > maximum) stop('request_limit');
  for (const character of rest) {
    const code = character.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes > maximum) stop('request_limit');
  }
  return bytes;
}
/** Every append is admitted before joining; chunks keep allocation overhead bounded. */
export class BoundedText {
  private readonly parts: string[] = [];
  private pending = '';
  private bytes = 0;
  private chars = 0;
  constructor(
    private readonly maxBytes: number,
    private readonly maxChars = Infinity,
  ) {}
  append(value: string): void {
    if (value.length > this.maxChars - this.chars) stop('request_limit');
    const bytes = utf8Bytes(value, this.maxBytes - this.bytes);
    this.bytes += bytes;
    this.chars += value.length;
    for (let offset = 0; offset < value.length; offset += 1024) {
      this.pending += value.slice(offset, offset + 1024);
      if (this.pending.length >= 1024) {
        this.parts.push(this.pending);
        this.pending = '';
      }
    }
  }
  finish(): string {
    return this.parts.join('') + this.pending;
  }
}
const escape = (character: string): string =>
  character === '"' || character === '\\'
    ? '\\' + character
    : '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0');
export function quoted(writer: BoundedText, value: string): void {
  writer.append('"');
  // Escapes can make text six times as long: each part is admitted before the next is made.
  for (let offset = 0; offset < value.length; offset += quotedChars)
    writer.append(value.slice(offset, offset + quotedChars).replace(escaped, escape));
  writer.append('"');
}
