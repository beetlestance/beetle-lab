/**
 * How a run's inputs reach a remote agent (decision 078). Before the offer the backend posts the run's list; the
 * agent answers with the files it does not hold and how much of each it has, and the backend puts the rest in
 * pieces. What arrived of a cut piece is kept, so a file gets there over a link of any speed.
 */
export const INPUT_TRANSFER_BYTES = 8_388_608;
export const INPUT_TRANSFER_FILES = 128;
export const INPUT_PIECE_BYTES = 524_288;
export const INPUT_PIECE_MS = 10_000;

export interface TransferInput {
  readonly id: string;
  readonly sha256: string;
  readonly bytes: number;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fields = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object') throw new Error('Invalid input list');
  return value as Record<string, unknown>;
};
function transferInput(value: unknown): TransferInput {
  const { id, sha256, bytes } = fields(value);
  const name = typeof id === 'string' ? id.toLowerCase() : '';
  if (!uuid.test(name) || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256))
    throw new Error('Invalid input list');
  if (!Number.isSafeInteger(bytes) || (bytes as number) < 0 || (bytes as number) > INPUT_TRANSFER_BYTES)
    throw new Error('Invalid input list');
  return { id: name, sha256, bytes: bytes as number };
}
/** A file the agent lacks: its position in the list, and the bytes of it that are already there. */
export interface MissingInput {
  readonly at: number;
  readonly offset: number;
}
/** The run's inputs, in the offer's order. */
export function transferList(value: unknown): TransferInput[] {
  const { inputs } = fields(value);
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > INPUT_TRANSFER_FILES)
    throw new Error('Invalid input list');
  return inputs.map(transferInput);
}
/** `busy`: the agent is still taking a piece, so the offsets may be behind; ask again before sending. */
export interface InputReply {
  readonly missing: readonly MissingInput[];
  readonly busy: boolean;
}
export function inputReply(value: unknown, inputs: readonly TransferInput[]): InputReply {
  const { missing, busy } = fields(value);
  if (typeof busy !== 'boolean') throw new Error('Invalid input reply');
  return { missing: missingInputs(missing, inputs), busy };
}
function missingInputs(missing: unknown, inputs: readonly TransferInput[]): MissingInput[] {
  if (!Array.isArray(missing) || missing.length > inputs.length) throw new Error('Invalid input reply');
  const seen = new Set<unknown>();
  return missing.map((entry) => {
    const { at, offset } = fields(entry);
    const input = Number.isInteger(at) ? inputs[at as number] : undefined;
    if (!input || seen.has(at)) throw new Error('Invalid input reply');
    if (!Number.isSafeInteger(offset) || (offset as number) < 0 || (offset as number) > input.bytes)
      throw new Error('Invalid input reply');
    seen.add(at);
    return { at: at as number, offset: offset as number };
  });
}
