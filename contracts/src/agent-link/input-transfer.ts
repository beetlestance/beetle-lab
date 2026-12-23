/**
 * How a run's inputs reach a remote agent (decision 078). Before the offer the backend posts the run's list; the
 * agent answers with the positions it does not hold, and the backend puts each of those by position.
 */
export const INPUT_TRANSFER_BYTES = 8_388_608;
export const INPUT_TRANSFER_FILES = 128;
export const INPUT_TRANSFER_MS = 30_000;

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
/** The run's inputs, in the offer's order. */
export function transferList(value: unknown): TransferInput[] {
  const { inputs } = fields(value);
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > INPUT_TRANSFER_FILES)
    throw new Error('Invalid input list');
  return inputs.map(transferInput);
}
/** Positions in the list the agent still needs. */
export function missingInputs(value: unknown, count: number): number[] {
  const { missing } = fields(value);
  if (!Array.isArray(missing) || missing.length > count || new Set(missing).size !== missing.length)
    throw new Error('Invalid input reply');
  if (!missing.every((at) => Number.isInteger(at) && at >= 0 && at < count)) throw new Error('Invalid input reply');
  return missing as number[];
}
