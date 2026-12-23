import type { ApiClient, ApiClientFailure } from '../client/types.js';
import { exportContentPath } from '../export-content.js';
import type { ExportJob, InputRecord, WorkspaceScope } from '../generated/types.js';
import { createInputTransferClient } from '../input-transfer/index.js';
import { INPUT_CHUNK_BYTES } from '../input-content.js';
import type { InputTransferOptions } from '../input-transfer-types.js';
import { LabCallError, value } from './failure.js';

/** The seal is its own change, so it needs its own request ID; deriving it keeps a repeated upload safe. */
function sealRequestId(requestId: string): string {
  const last = (Number.parseInt(requestId.slice(-1), 16) ^ 1).toString(16);
  return `${requestId.slice(0, -1)}${last}`;
}
export interface Upload {
  readonly scope: WorkspaceScope;
  readonly requestId: string;
  readonly name: string;
  readonly content: Uint8Array;
}
async function sendChunks(options: InputTransferOptions, record: InputRecord, content: Uint8Array): Promise<void> {
  const transfer = createInputTransferClient(options);
  try {
    let current = record;
    while (current.offset < content.length) {
      const offset = current.offset;
      const chunk = content.slice(offset, offset + INPUT_CHUNK_BYTES);
      const sent = await transfer.append({ record: current, offset, chunk });
      if (!sent.ok) {
        // 'busy' and 'closed' are this client's own states; the rest carries what the API said.
        const { kind, status, protocol } = sent.error as ApiClientFailure;
        throw new LabCallError({ kind, status, error: protocol });
      }
      current = sent.value;
    }
  } finally {
    await transfer.close();
  }
}
/** Creates, sends and seals an input. Repeating it with the same request ID carries on where it stopped. */
export async function uploadInput(
  api: ApiClient,
  transfer: InputTransferOptions,
  upload: Upload,
): Promise<InputRecord> {
  const { organizationId, workspaceId } = upload.scope;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(upload.content));
  const sha256 = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const { scope, requestId, name, content } = upload;
  const record = await value(
    api.createInput({
      params: { organizationId, workspaceId },
      body: { scope, requestId, name, sha256, bytes: content.length },
    }),
  );
  const params = { organizationId, workspaceId, inputId: record.id };
  let current = await value(api.getInput({ params }));
  if (current.state !== 'staging') return current;
  await sendChunks(transfer, current, content);
  current = await value(api.getInput({ params }));
  await value(
    api.sealInput({ params, body: { scope, requestId: sealRequestId(requestId), expectedVersion: current.version } }),
  );
  return value(api.getInput({ params }));
}

export interface ScriptExport {
  readonly job: ExportJob;
  /** Present once the job is ready. */
  readonly script?: string;
}
/** Asks for a standalone script of what a run executed, waits a while for it, and reads it. */
export async function exportRunScript(
  api: ApiClient,
  options: InputTransferOptions,
  request: { scope: WorkspaceScope; runId: string; requestId: string; waitMs: number },
): Promise<ScriptExport> {
  const { organizationId, workspaceId } = request.scope;
  const made = await value(
    api.createRunExport({
      params: { organizationId, workspaceId, runId: request.runId },
      body: { scope: request.scope, requestId: request.requestId },
    }),
  );
  const params = { organizationId, workspaceId, exportId: made.id };
  const deadline = Date.now() + request.waitMs;
  let job = await value(api.getExport({ params }));
  while (['queued', 'dispatching', 'generating', 'publishing'].includes(job.state) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    job = await value(api.getExport({ params }));
  }
  if (job.state !== 'ready') return { job };
  const reply = await (options.fetch ?? fetch)(new URL(exportContentPath(params), options.baseUrl), {
    headers: { ...options.headers },
    redirect: 'error',
  });
  if (!reply.ok) throw new LabCallError({ kind: 'response', status: reply.status });
  return { job, script: await reply.text() };
}
