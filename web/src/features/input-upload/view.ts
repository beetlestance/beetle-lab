import type { InputRecord } from '@beetle/contracts/api';
import { extension, formatBytes, plural } from '../inputs/format.js';
import type { UploadState } from './workflow.js';

export const maximumBytes = 8 * 1024 * 1024;

/**
 * Which "Overlay / Upload input" board the dialog shows. Before a draft starts the chosen file
 * decides; after that only the workflow's confirmed record does, never a local guess.
 */
export type UploadStage =
  | 'choose'
  | 'too-large'
  | 'ready'
  | 'checking'
  | 'uploading'
  | 'stopped'
  | 'publishing'
  | 'published'
  | 'failed'
  | 'attention';

export function uploadStage(state: UploadState, file: File | undefined): UploadStage {
  if (!state.retained) {
    if (!file) return 'choose';
    return file.size > maximumBytes ? 'too-large' : 'ready';
  }
  const record = state.record;
  if (!record) return state.busy ? 'checking' : 'attention';
  if (record.state === 'published') return 'published';
  if (record.state === 'failed') return 'failed';
  if (record.state === 'publishing') return 'publishing';
  if (record.state !== 'staging') return 'attention';
  return stagingStage(state, record);
}

function stagingStage(state: UploadState, record: InputRecord): UploadStage {
  // Every byte confirmed: the seal is in flight, or it needs an explicit replay.
  if (record.offset >= record.bytes) return state.busy ? 'publishing' : 'attention';
  if (state.busy) return 'uploading';
  return state.phase === 'refresh' || state.phase === 'resume' ? 'stopped' : 'attention';
}

/** "3.0 of 6.2 MB": the unit is written once when both sizes share it. */
export function partOf(part: number, total: number): string {
  const whole = formatBytes(total);
  const piece = formatBytes(part);
  const unit = whole.split(' ')[1];
  return piece.endsWith(` ${unit}`) && part >= 1000 ? `${piece.split(' ')[0]} of ${whole}` : `${piece} of ${whole}`;
}

/** "6.2 MB · CSV" before publication; "6.2 MB · 48,210 rows · 6 columns" once measured. */
export function fileFacts(name: string, bytes: number, record?: InputRecord): string {
  const parts = [formatBytes(bytes)];
  const measured = record?.state === 'published' && typeof record.rowCount === 'number';
  if (measured) {
    parts.push(plural(record.rowCount!, 'row'));
    if (typeof record.columnCount === 'number') parts.push(plural(record.columnCount, 'column'));
  } else {
    const kind = extension(name);
    if (kind) parts.push(kind);
  }
  return parts.join(' · ');
}
