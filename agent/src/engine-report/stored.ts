import type { EngineLinkDownload } from '@beetle/contracts/engine-link';
import { ENGINE_LINK_NAME } from '@beetle/contracts/engine-link';
import { staged } from './inventory.js';
import type { StoredInput } from './object-inputs.js';

const MAX_JSON_BYTES = 1_048_576;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
export interface StoredFile {
  readonly name: string;
  readonly input: StoredInput;
}
async function readJson(folder: string, name: string): Promise<Record<string, unknown>> {
  const file = await staged(folder, name);
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of file.stream as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_JSON_BYTES) throw new Error('inventory');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
  } finally {
    await file.handle.close().catch(() => undefined);
  }
}
const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
    : [];
const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
function stored(scope: Record<string, unknown>, item: Record<string, unknown>): StoredInput {
  const { organizationId, workspaceId } = scope;
  const { id, sha256, bytes } = item;
  const sealed = typeof sha256 === 'string' && /^[0-9a-f]{64}$/u.test(sha256);
  if (!isUuid(organizationId) || !isUuid(workspaceId) || !isUuid(id) || !sealed) throw new Error('inventory');
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) throw new Error('inventory');
  return { organizationId, workspaceId, id, sha256, bytes };
}
/** The inputs a run reads from the artefact store: the staged offer names them, `staging.json` gives their file names. */
export async function storedFiles(folder: string, onDisk: ReadonlySet<string>): Promise<readonly StoredFile[]> {
  const [offer, staging] = await Promise.all([readJson(folder, 'offer.json'), readJson(folder, 'staging.json')]);
  const offered = new Map(records(offer.inputs).map((item) => [item.id, item]));
  const files: StoredFile[] = [];
  for (const { fileName, inputId } of records(staging.inputFiles)) {
    const item = offered.get(inputId);
    if (typeof fileName !== 'string' || !ENGINE_LINK_NAME.test(fileName) || onDisk.has(fileName) || !item) continue;
    files.push({ name: fileName, input: stored(staging, item) });
  }
  return files;
}
export const described = (file: StoredFile, url?: string): EngineLinkDownload => ({
  kind: 'input',
  name: file.name,
  size: file.input.bytes,
  sha256: file.input.sha256,
  ...(url ? { url } : {}),
});
