import { OutputByteError } from '../../ports/output-bytes.js';
import { OutputSourceError } from '@beetle/contracts/output-source';
import { OutputTransferError } from '../../ports/output-transfer.js';
import { storeFailed } from '../../ports/store-failure.js';
import type { OutputTransferCode } from '../../ports/output-transfer.js';

export function fail(code: OutputTransferCode): never {
  throw new OutputTransferError(code);
}
export function requireTransfer(condition: unknown, code: OutputTransferCode = 'integrity'): asserts condition {
  if (!condition) fail(code);
}
export function safeError(error: unknown): OutputTransferError {
  try {
    return classify(error);
  } catch {
    return new OutputTransferError('storage');
  }
}
function classify(error: unknown): OutputTransferError {
  if (error instanceof OutputTransferError) return transferError(error);
  if (error instanceof OutputSourceError) return new OutputTransferError('integrity');
  if (error instanceof OutputByteError) {
    return byteError(error);
  }
  if (error instanceof Error) {
    return refusalError(error);
  }
  return new OutputTransferError('storage');
}
function transferError(error: OutputTransferError): OutputTransferError {
  const codes: readonly OutputTransferCode[] = [
    'invalid_input',
    'busy',
    'closed',
    'cancelled',
    'source_unavailable',
    'source_absent',
    'transport',
    'conflict',
    'integrity',
    'damaged',
    'storage',
    'cleanup',
    'store_unavailable',
  ];
  return new OutputTransferError(codes.includes(error.code) ? error.code : 'storage');
}
/**
 * A full metadata mailbox refused the call before it was sent: retry on a later turn. Only the
 * store failing is `storage`; any other refusal is about this source's evidence (decision 078).
 */
function refusalError(error: Error): OutputTransferError {
  const code: unknown = Object.getOwnPropertyDescriptor(error, 'code')?.value;
  if (storeFailed(error)) return new OutputTransferError('storage');
  return new OutputTransferError(code === 'conflict' ? 'conflict' : code === 'queue_full' ? 'busy' : 'integrity');
}

function byteError(error: OutputByteError): OutputTransferError {
  switch (error.code) {
    case 'busy':
      return new OutputTransferError('busy');
    case 'cleanup':
      return new OutputTransferError('cleanup');
    case 'cancelled':
    case 'deadline':
      return new OutputTransferError('cancelled');
    case 'integrity':
    case 'damaged':
    case 'custody_missing':
      return new OutputTransferError('integrity');
    case 'unavailable':
      return new OutputTransferError('store_unavailable');
    default:
      return new OutputTransferError('storage');
  }
}
